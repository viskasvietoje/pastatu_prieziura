import { readFileSync } from "node:fs";
import { GoogleAuth } from "google-auth-library";

/** Read-only Google Drive access with the service account (old invoice PDFs). */
let client: Awaited<ReturnType<GoogleAuth["getClient"]>> | null = null;

export async function driveClient() {
  if (client) return client;
  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const auth = new GoogleAuth({
    credentials: JSON.parse(readFileSync(keyFile, "utf8")),
    scopes: ["https://www.googleapis.com/auth/drive.readonly"],
  });
  client = await auth.getClient();
  return client;
}

export async function downloadDriveFile(fileId: string): Promise<Uint8Array> {
  const c = await driveClient();
  const res = await c.request<ArrayBuffer>({
    url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    responseType: "arraybuffer",
  });
  return new Uint8Array(res.data);
}

/** "drive:<id>" or a Drive link → file id. */
export function driveFileId(ref: string | null): string | null {
  if (!ref) return null;
  if (ref.startsWith("drive:")) return ref.slice(6);
  return /drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?id=)([\w-]+)/.exec(ref)?.[1] ?? null;
}
