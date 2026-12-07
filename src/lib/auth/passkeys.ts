import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import type { AuthenticationResponseJSON, AuthenticatorTransportFuture, RegistrationResponseJSON } from "@simplewebauthn/types";
import { prisma } from "@/lib/prisma";

/** The site passkeys belong to: NEXTAUTH_URL's host (the address people open). */
function relyingParty() {
  const url = new URL(process.env.NEXTAUTH_URL || process.env.AUTH_URL || "http://localhost:3000");
  return { rpID: url.hostname, origin: url.origin, rpName: "Pastatai" };
}

// Challenges wait here (one server process), single use, 5 minutes; the browser holds only an id.
type Pending = { challenge: string; userId: string | null; expires: number };
const store = ((globalThis as { __passkeyChallenges?: Map<string, Pending> }).__passkeyChallenges ??= new Map());
const COOKIE = "pk_challenge";

async function keepChallenge(challenge: string, userId: string | null) {
  const now = Date.now();
  for (const [k, v] of store) if (v.expires < now) store.delete(k);
  const id = randomBytes(18).toString("base64url");
  store.set(id, { challenge, userId, expires: now + 5 * 60_000 });
  (await cookies()).set(COOKIE, id, { httpOnly: true, sameSite: "strict", secure: relyingParty().origin.startsWith("https:"), maxAge: 300, path: "/" });
}
async function takeChallenge(): Promise<Pending | null> {
  const jar = await cookies();
  const id = jar.get(COOKIE)?.value;
  if (!id) return null;
  jar.delete(COOKIE);
  const p = store.get(id);
  store.delete(id);
  return p && p.expires > Date.now() ? p : null;
}

export async function registrationOptions(user: { id: string; email: string; name: string }) {
  const { rpID, rpName } = relyingParty();
  const existing = await prisma.passkey.findMany({ where: { userId: user.id }, select: { credentialId: true, transports: true } });
  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userID: user.id,
    userName: user.email,
    userDisplayName: user.name,
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({
      id: isoBase64URL.toBuffer(c.credentialId),
      type: "public-key" as const,
      transports: c.transports as AuthenticatorTransportFuture[],
    })),
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
  });
  await keepChallenge(options.challenge, user.id);
  return options;
}

export async function registerPasskey(userId: string, response: RegistrationResponseJSON, name: string) {
  const pending = await takeChallenge();
  if (!pending || pending.userId !== userId) throw new Error("Užklausa pasibaigė — bandykite dar kartą.");
  const { rpID, origin } = relyingParty();
  const v = await verifyRegistrationResponse({ response, expectedChallenge: pending.challenge, expectedOrigin: origin, expectedRPID: rpID });
  if (!v.verified || !v.registrationInfo) throw new Error("Rakto patvirtinti nepavyko.");
  const { credentialID, credentialPublicKey, counter } = v.registrationInfo;
  return prisma.passkey.create({
    data: {
      userId,
      credentialId: isoBase64URL.fromBuffer(credentialID),
      publicKey: Buffer.from(credentialPublicKey),
      counter,
      transports: response.response.transports ?? [],
      name: name.trim().slice(0, 60) || "Passkey",
    },
  });
}

/** Sign-in: any of the site's passkeys (the browser offers the person's own). */
export async function authenticationOptions() {
  const { rpID } = relyingParty();
  const options = await generateAuthenticationOptions({ rpID, userVerification: "preferred" });
  await keepChallenge(options.challenge, null);
  return options;
}

/** The user a passkey answer belongs to, or null. */
export async function verifyPasskeyLogin(response: AuthenticationResponseJSON): Promise<string | null> {
  const pending = await takeChallenge();
  if (!pending) return null;
  const key = await prisma.passkey.findUnique({ where: { credentialId: response.id } });
  if (!key) return null;
  const { rpID, origin } = relyingParty();
  const v = await verifyAuthenticationResponse({
    response,
    expectedChallenge: pending.challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    authenticator: {
      credentialID: isoBase64URL.toBuffer(key.credentialId),
      credentialPublicKey: new Uint8Array(key.publicKey),
      counter: key.counter,
      transports: key.transports as AuthenticatorTransportFuture[],
    },
  }).catch(() => null);
  if (!v?.verified) return null;
  await prisma.passkey.update({ where: { id: key.id }, data: { counter: v.authenticationInfo.newCounter, lastUsedAt: new Date() } });
  return key.userId;
}
