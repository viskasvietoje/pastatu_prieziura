"use server";

import { AuthError, CredentialsSignin } from "next-auth";
import { signIn } from "@/auth";
import { authenticationOptions } from "@/lib/auth/passkeys";

export type LoginResult = { error?: string; needCode?: boolean };

export async function loginAction(_prev: LoginResult, formData: FormData): Promise<LoginResult> {
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");
  const code = String(formData.get("code") ?? "").replace(/\s/g, "");

  try {
    await signIn("credentials", {
      email,
      password,
      code,
      redirectTo: "/app",
    });
    return {};
  } catch (err) {
    if (err instanceof CredentialsSignin && err.code === "totp_required") return { needCode: true };
    if (err instanceof CredentialsSignin && err.code === "totp_invalid") return { needCode: true, error: "Neteisingas kodas. Bandykite dar kartą." };
    if (err instanceof AuthError) {
      return { error: "Neteisingas el. paštas arba slaptažodis." };
    }
    throw err;
  }
}

/** Step one of signing in with a passkey: the challenge for the browser. */
export async function passkeyLoginOptionsAction() {
  return authenticationOptions();
}

/** Step two: the browser's signed answer. */
export async function passkeyLoginAction(response: string): Promise<LoginResult> {
  try {
    await signIn("passkey", { response, redirectTo: "/app" });
    return {};
  } catch (err) {
    if (err instanceof AuthError) return { error: "Prisijungti su šiuo raktu nepavyko." };
    throw err;
  }
}
