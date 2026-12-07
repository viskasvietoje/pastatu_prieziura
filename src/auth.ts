import NextAuth, { CredentialsSignin } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { logAction } from "@/lib/audit";
import { openSecret, verifyTotp } from "@/lib/auth/totp";
import { verifyPasskeyLogin } from "@/lib/auth/passkeys";

/** The password was right; the account also wants its authenticator app's code. */
export class TotpRequired extends CredentialsSignin {
  code = "totp_required";
}
export class TotpInvalid extends CredentialsSignin {
  code = "totp_invalid";
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  providers: [
    Credentials({
      credentials: {
        email: { label: "El. paštas", type: "email" },
        password: { label: "Slaptažodis", type: "password" },
        code: { label: "Kodas", type: "text" },
      },
      async authorize(credentials) {
        const email = credentials?.email;
        const password = credentials?.password;
        if (typeof email !== "string" || typeof password !== "string") {
          return null;
        }

        const user = await prisma.user.findUnique({
          where: { email: email.toLowerCase().trim() },
        });
        if (!user || user.status === "DISABLED") {
          return null;
        }

        const valid = await bcrypt.compare(password, user.passwordHash);
        const actor = { id: user.id, name: user.name, organizationId: user.organizationId };
        if (!valid) {
          await logAction(actor, "auth.login_failed", `Nesėkmingas prisijungimas (${user.email}): neteisingas slaptažodis`, {
            entityType: "user",
            entityId: user.id,
          });
          return null;
        }
        // Two-step sign-in when the person has turned on an authenticator app.
        if (user.totpEnabledAt && user.totpSecret) {
          const code = typeof credentials?.code === "string" ? credentials.code : "";
          if (!code) throw new TotpRequired();
          const secret = openSecret(user.totpSecret);
          if (!secret || !verifyTotp(secret, code)) {
            await logAction(actor, "auth.login_failed", `Nesėkmingas prisijungimas (${user.email}): neteisingas 2FA kodas`, {
              entityType: "user",
              entityId: user.id,
            });
            throw new TotpInvalid();
          }
        }
        await logAction(actor, "auth.login", `Prisijungė ${user.email}`, { entityType: "user", entityId: user.id });

        return { id: user.id, email: user.email, name: user.name };
      },
    }),
    Credentials({
      id: "passkey",
      name: "Passkey",
      credentials: { response: { type: "text" } },
      async authorize(credentials) {
        if (typeof credentials?.response !== "string") return null;
        let response;
        try {
          response = JSON.parse(credentials.response);
        } catch {
          return null;
        }
        const userId = await verifyPasskeyLogin(response);
        if (!userId) return null;
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user || user.status === "DISABLED") return null;
        await logAction({ id: user.id, name: user.name, organizationId: user.organizationId }, "auth.login", `Prisijungė ${user.email} (passkey)`, {
          entityType: "user",
          entityId: user.id,
        });
        return { id: user.id, email: user.email, name: user.name };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.uid = user.id;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user && token.uid) {
        session.user.id = token.uid as string;
      }
      return session;
    },
  },
});
