"use server";

import bcrypt from "bcryptjs";
import QRCode from "qrcode";
import { revalidatePath } from "next/cache";
import type { RegistrationResponseJSON } from "@simplewebauthn/types";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/current-user";
import { describeChanges, logAction } from "@/lib/audit";
import { newTotpSecret, openSecret, otpauthUri, sealSecret, verifyTotp } from "@/lib/auth/totp";
import { registerPasskey, registrationOptions } from "@/lib/auth/passkeys";

export type AccountResult = { error?: string; success?: string };
export type AccountInfo = {
  firstName: string;
  lastName: string;
  email: string;
  totpEnabled: boolean;
  passkeys: Array<{ id: string; name: string; createdAt: string; lastUsedAt: string | null }>;
};

const actorOf = (u: { id: string; name: string; organizationId: string }) => ({ id: u.id, name: u.name, organizationId: u.organizationId });

/** The signed-in person's own account, for the account dialog. */
export async function myAccountAction(): Promise<AccountInfo> {
  const me = await requireUser();
  const u = await prisma.user.findUniqueOrThrow({
    where: { id: me.id },
    select: { name: true, email: true, totpEnabledAt: true, passkeys: { orderBy: { createdAt: "asc" } } },
  });
  const [firstName, ...rest] = u.name.split(" ");
  return {
    firstName,
    lastName: rest.join(" "),
    email: u.email,
    totpEnabled: !!u.totpEnabledAt,
    passkeys: u.passkeys.map((p) => ({
      id: p.id,
      name: p.name,
      createdAt: p.createdAt.toISOString(),
      lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
    })),
  };
}

export async function updateMyNameAction(firstName: string, lastName: string): Promise<AccountResult> {
  const me = await requireUser();
  const name = `${firstName.trim()} ${lastName.trim()}`.trim().replace(/\s+/g, " ");
  if (!firstName.trim()) return { error: "Įveskite vardą." };
  if (name.length > 120) return { error: "Per ilgas vardas." };
  await prisma.user.update({ where: { id: me.id }, data: { name } });
  const changes = describeChanges([{ label: "Vardas", from: me.name, to: name }]);
  if (changes) await logAction(actorOf(me), "account.update", `${me.email}: ${changes}`, { entityType: "user", entityId: me.id });
  revalidatePath("/app", "layout");
  return { success: "Išsaugota." };
}

export async function changeMyPasswordAction(current: string, next: string): Promise<AccountResult> {
  const me = await requireUser();
  const u = await prisma.user.findUniqueOrThrow({ where: { id: me.id }, select: { passwordHash: true } });
  if (!(await bcrypt.compare(current, u.passwordHash))) return { error: "Neteisingas dabartinis slaptažodis." };
  if (next.length < 8) return { error: "Naujas slaptažodis turi būti bent 8 simbolių." };
  if (next === current) return { error: "Naujas slaptažodis sutampa su dabartiniu." };
  await prisma.user.update({ where: { id: me.id }, data: { passwordHash: await bcrypt.hash(next, 12) } });
  await logAction(actorOf(me), "account.password", `${me.email}: pakeistas slaptažodis`, { entityType: "user", entityId: me.id });
  return { success: "Slaptažodis pakeistas." };
}

/** Step one of turning on the authenticator app: a new secret and its QR code (not yet active). */
export async function startTotpAction(): Promise<AccountResult & { secret?: string; qr?: string }> {
  const me = await requireUser();
  const u = await prisma.user.findUniqueOrThrow({ where: { id: me.id }, select: { totpEnabledAt: true } });
  if (u.totpEnabledAt) return { error: "Dviejų žingsnių patvirtinimas jau įjungtas." };
  const secret = newTotpSecret();
  await prisma.user.update({ where: { id: me.id }, data: { totpSecret: sealSecret(secret) } });
  const qr = await QRCode.toDataURL(otpauthUri(secret, me.email), { margin: 1, width: 200 });
  return { secret: secret.replace(/(.{4})/g, "$1 ").trim(), qr };
}

/** Step two: the first code from the app turns it on. */
export async function confirmTotpAction(code: string): Promise<AccountResult> {
  const me = await requireUser();
  const u = await prisma.user.findUniqueOrThrow({ where: { id: me.id }, select: { totpSecret: true, totpEnabledAt: true } });
  const secret = u.totpSecret ? openSecret(u.totpSecret) : null;
  if (!secret) return { error: "Pradėkite iš naujo." };
  if (!verifyTotp(secret, code)) return { error: "Kodas neteisingas — patikrinkite laiką telefone ir bandykite dar kartą." };
  await prisma.user.update({ where: { id: me.id }, data: { totpEnabledAt: new Date() } });
  await logAction(actorOf(me), "account.totp", `${me.email}: įjungtas dviejų žingsnių patvirtinimas (TOTP)`, { entityType: "user", entityId: me.id });
  return { success: "Įjungta. Prisijungiant bus prašoma kodo." };
}

export async function disableTotpAction(password: string): Promise<AccountResult> {
  const me = await requireUser();
  const u = await prisma.user.findUniqueOrThrow({ where: { id: me.id }, select: { passwordHash: true } });
  if (!(await bcrypt.compare(password, u.passwordHash))) return { error: "Neteisingas slaptažodis." };
  await prisma.user.update({ where: { id: me.id }, data: { totpSecret: null, totpEnabledAt: null } });
  await logAction(actorOf(me), "account.totp", `${me.email}: išjungtas dviejų žingsnių patvirtinimas (TOTP)`, { entityType: "user", entityId: me.id });
  return { success: "Išjungta." };
}

export async function passkeyOptionsAction() {
  const me = await requireUser();
  return registrationOptions({ id: me.id, email: me.email, name: me.name });
}

export async function addPasskeyAction(response: string, name: string): Promise<AccountResult> {
  const me = await requireUser();
  let parsed: RegistrationResponseJSON;
  try {
    parsed = JSON.parse(response);
  } catch {
    return { error: "Neteisingas atsakymas." };
  }
  try {
    const key = await registerPasskey(me.id, parsed, name);
    await logAction(actorOf(me), "account.passkey", `${me.email}: pridėtas raktas „${key.name}“`, { entityType: "user", entityId: me.id });
    return { success: "Raktas pridėtas." };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Rakto pridėti nepavyko." };
  }
}

export async function deletePasskeyAction(id: string): Promise<AccountResult> {
  const me = await requireUser();
  const key = await prisma.passkey.findFirst({ where: { id, userId: me.id } });
  if (!key) return { error: "Raktas nerastas." };
  await prisma.passkey.delete({ where: { id } });
  await logAction(actorOf(me), "account.passkey", `${me.email}: pašalintas raktas „${key.name}“`, { entityType: "user", entityId: me.id });
  return { success: "Pašalinta." };
}
