"use server";

import { AuthError } from "next-auth";
import { signIn } from "@/auth";

export type LoginResult = { error?: string };

export async function loginAction(_prev: LoginResult, formData: FormData): Promise<LoginResult> {
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");

  try {
    await signIn("credentials", {
      email,
      password,
      redirectTo: "/app",
    });
    return {};
  } catch (err) {
    if (err instanceof AuthError) {
      return { error: "Neteisingas el. paštas arba slaptažodis." };
    }
    throw err;
  }
}
