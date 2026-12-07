import { redirect } from "next/navigation";

/** ESO statements are uploaded with the supplier invoices now (Tiekėjai → Įkelti). */
export default function EsoPage() {
  redirect("/app/suppliers");
}
