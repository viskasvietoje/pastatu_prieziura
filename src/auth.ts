import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { logAction } from "@/lib/audit";

export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  providers: [
    Credentials({
      credentials: {
        email: { label: "El. paštas", type: "email" },
        password: { label: "Slaptažodis", type: "password" },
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
        await logAction(actor, "auth.login", `Prisijungė ${user.email}`, { entityType: "user", entityId: user.id });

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
