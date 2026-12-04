/**
 * Checks the Backblaze B2 setup: credentials, write/read/delete, and that the
 * bucket is NOT publicly readable.
 *
 *   npm run storage:check
 */
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { b2, b2Config, getObject, putObject } from "../src/lib/storage/b2";

async function main() {
  const cfg = b2Config();
  if (!cfg) {
    console.error("Trūksta B2_ENDPOINT, B2_BUCKET, B2_KEY_ID, B2_APP_KEY (.env).");
    process.exit(1);
  }
  console.log(`Bucket: ${cfg.bucket}, endpoint: ${cfg.endpoint}, regionas: ${cfg.region}`);
  const key = `_check/${Date.now()}.txt`;
  const body = new TextEncoder().encode(`patikra ${new Date().toISOString()}`);

  await putObject(key, body, "text/plain");
  console.log("✓ įrašymas");
  const obj = await getObject(key);
  const back = await obj.Body!.transformToString();
  if (back !== new TextDecoder().decode(body)) throw new Error("perskaitytas turinys nesutampa");
  console.log("✓ skaitymas");

  // Without credentials the file must not be reachable.
  const publicUrl = `${cfg.endpoint.replace(/\/$/, "")}/${cfg.bucket}/${key}`;
  const res = await fetch(publicUrl);
  if (res.ok) console.log(`✗ BUCKET VIEŠAS — failą galima atsisiųsti be prisijungimo (${publicUrl}). Nustatykite „Private“.`);
  else console.log(`✓ bucket privatus (be prisijungimo: HTTP ${res.status})`);

  const { client, bucket } = b2();
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    console.log("✓ trynimas");
  } catch {
    console.log("• trinti neleidžiama (raktas be deleteFiles teisės) — tai gerai, sąskaitų niekas neištrins.");
  }
}

main().catch((err) => {
  console.error("✗", (err as Error).message);
  process.exit(1);
});
