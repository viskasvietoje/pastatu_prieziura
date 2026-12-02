"use server";

import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { signIn } from "@/auth";
import { DEFAULT_ROLES, SYSTEM_ADMIN_ROLE_NAME } from "@/lib/permissions";

export type RegisterResult = { error?: string };

function slugify(name: string) {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "imone";
}

export async function registerAction(
  _prev: RegisterResult,
  formData: FormData
): Promise<RegisterResult> {
  const companyName = String(formData.get("companyName") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "")
    .trim()
    .toLowerCase();
  const password = String(formData.get("password") ?? "");

  if (!companyName || !name || !email || !password) {
    return { error: "Prašome užpildyti visus laukus." };
  }
  if (password.length < 8) {
    return { error: "Slaptažodis turi būti bent 8 simbolių." };
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return { error: "Vartotojas su šiuo el. paštu jau egzistuoja." };
  }

  const baseSlug = slugify(companyName);
  let slug = baseSlug;
  let attempt = 0;
  while (await prisma.organization.findUnique({ where: { slug } })) {
    attempt += 1;
    slug = `${baseSlug}-${attempt}`;
  }

  const passwordHash = await bcrypt.hash(password, 12);

  await prisma.$transaction(async (tx) => {
    const organization = await tx.organization.create({
      data: { name: companyName, slug },
    });

    const roles = await Promise.all(
      DEFAULT_ROLES.map((role) =>
        tx.role.create({
          data: { ...role, organizationId: organization.id },
        })
      )
    );

    const adminRole = roles.find((r) => r.name === SYSTEM_ADMIN_ROLE_NAME)!;

    await tx.user.create({
      data: {
        organizationId: organization.id,
        roleId: adminRole.id,
        name,
        email,
        passwordHash,
      },
    });
  });

  await signIn("credentials", { email, password, redirectTo: "/app" });
  return {};
}
