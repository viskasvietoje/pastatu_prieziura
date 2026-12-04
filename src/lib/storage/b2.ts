import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type GetObjectCommandOutput,
} from "@aws-sdk/client-s3";

/**
 * Backblaze B2 through its S3-compatible API. The bucket is private: files are
 * only ever read by the server, which checks the user's permissions first.
 *
 *   B2_ENDPOINT   https://s3.eu-central-003.backblazeb2.com  (bucket's "Endpoint")
 *   B2_REGION     eu-central-003                             (the part after "s3.")
 *   B2_BUCKET     bucket name
 *   B2_KEY_ID     application key ID (keyID)
 *   B2_APP_KEY    application key (applicationKey)
 */
export type B2Config = { endpoint: string; region: string; bucket: string; keyId: string; appKey: string };

export function b2Config(): B2Config | null {
  const endpoint = process.env.B2_ENDPOINT?.trim();
  const bucket = process.env.B2_BUCKET?.trim();
  const keyId = process.env.B2_KEY_ID?.trim();
  const appKey = process.env.B2_APP_KEY?.trim();
  if (!endpoint || !bucket || !keyId || !appKey) return null;
  const url = endpoint.startsWith("http") ? endpoint : `https://${endpoint}`;
  const region = process.env.B2_REGION?.trim() || /s3\.([a-z0-9-]+)\.backblazeb2\.com/.exec(url)?.[1] || "us-east-1";
  return { endpoint: url, region, bucket, keyId, appKey };
}

let cached: { client: S3Client; bucket: string } | null = null;

export function b2(): { client: S3Client; bucket: string } {
  if (cached) return cached;
  const cfg = b2Config();
  if (!cfg) throw new Error("Backblaze B2 nesukonfigūruotas: trūksta B2_ENDPOINT, B2_BUCKET, B2_KEY_ID arba B2_APP_KEY.");
  cached = {
    bucket: cfg.bucket,
    client: new S3Client({
      endpoint: cfg.endpoint,
      region: cfg.region,
      credentials: { accessKeyId: cfg.keyId, secretAccessKey: cfg.appKey },
      forcePathStyle: true,
      // B2 does not support the newer default request/response checksums.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    }),
  };
  return cached;
}

export async function putObject(key: string, body: Uint8Array, contentType: string, metadata: Record<string, string> = {}) {
  const { client, bucket } = b2();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      // Metadata must be ASCII.
      Metadata: Object.fromEntries(Object.entries(metadata).map(([k, v]) => [k, encodeURIComponent(v)])),
    })
  );
}

export async function objectExists(key: string): Promise<{ size: number } | null> {
  const { client, bucket } = b2();
  try {
    const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return { size: Number(head.ContentLength ?? 0) };
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 404) return null;
    throw err;
  }
}

export async function getObject(key: string): Promise<GetObjectCommandOutput> {
  const { client, bucket } = b2();
  return client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
}

/** Where an invoice PDF lives in the bucket. Stable: does not depend on names that can change. */
export function invoicePdfKey(inv: {
  buildingId: string;
  year: number;
  month: number;
  unitCode: string;
  series: string | null;
  number: number | null;
  id: string;
}) {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "_");
  const name = inv.series && inv.number !== null ? `${inv.series}-${inv.number}` : inv.id;
  return `invoices/${inv.buildingId}/${inv.year}/${String(inv.month).padStart(2, "0")}/${safe(inv.unitCode)}_${safe(name)}.pdf`;
}
