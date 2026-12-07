import { redirect } from "next/navigation";

/** Roles live on the users page now. */
export default function RolesPage() {
  redirect("/app/users?tab=roles");
}
