import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/current-user";

export default async function RootPage() {
  const user = await getCurrentUser();
  redirect(user ? "/app" : "/login");
}
