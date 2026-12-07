"use server";

import { revalidatePath } from "next/cache";
import {
  requireUser,
  canAccessBuilding,
  type CurrentUser,
} from "@/lib/current-user";
import { emailConfigured, emailSetupHint } from "@/lib/invoicing/email";
import {
  InvoiceError,
  issueInvoice,
  loadCompany,
  sendInvoice,
} from "@/lib/invoicing/issue";
import {
  bulkKey,
  bulkProgress,
  startBulk,
  stopBulk,
  type BulkProgress,
} from "@/lib/invoicing/bulk";
import { prisma } from "@/lib/prisma";

const actorOf = (u: CurrentUser) => ({
  id: u.id,
  name: u.name,
  organizationId: u.organizationId,
});

type Target = {
  buildingId: string;
  companyId: string;
  year: number;
  month: number;
};

async function guard(t: Target, manage: boolean) {
  const user = await requireUser();
  const allowed = manage
    ? user.permissions.canManageFinance
    : user.permissions.canViewFinance;
  if (!allowed || !canAccessBuilding(user, t.buildingId))
    return { error: "Neturite teisės išrašyti ir siųsti sąskaitų." } as const;
  if (
    !Number.isInteger(t.year) ||
    !Number.isInteger(t.month) ||
    t.month < 1 ||
    t.month > 12
  ) {
    return { error: "Neteisingas mėnuo." } as const;
  }
  const company = await loadCompany(user.organizationId, t.companyId);
  if (!company) return { error: "Įmonė nerasta." } as const;
  return { user, company } as const;
}

const message = (err: unknown) => {
  if (err instanceof InvoiceError) return err.message;
  console.error("[invoicing]", err);
  return "Nepavyko: " + (err instanceof Error ? err.message : String(err));
};
const refresh = (buildingId: string) => {
  revalidatePath(`/app/objects/${buildingId}/billing`);
  revalidatePath(`/app/objects/${buildingId}/finance`);
};

export async function issueInvoiceAction(
  t: Target & { unitId: string; rewrite?: boolean },
): Promise<{ error?: string; label?: string }> {
  const g = await guard(t, true);
  if ("error" in g) return g;
  try {
    const r = await issueInvoice({
      actor: actorOf(g.user),
      buildingId: t.buildingId,
      company: g.company,
      unitId: t.unitId,
      year: t.year,
      month: t.month,
      rewrite: t.rewrite,
    });
    refresh(t.buildingId);
    return { label: r.label };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function sendInvoiceAction(
  t: Target & { unitId: string },
): Promise<{ error?: string; to?: string; label?: string }> {
  const g = await guard(t, true);
  if ("error" in g) return g;
  try {
    const existing = await prisma.invoice.findFirst({
      where: {
        buildingId: t.buildingId,
        companyId: g.company.id,
        unitId: t.unitId,
        year: t.year,
        month: t.month,
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, source: true, pdfKey: true },
    });
    if (existing && existing.source !== "APP" && !existing.pdfKey) {
      return { error: "Senos sistemos sąskaita be PDF — išsiųsti negalima." };
    }
    let invoiceId = existing?.id;
    let label: string | undefined;
    if (!invoiceId) {
      const r = await issueInvoice({
        actor: actorOf(g.user),
        buildingId: t.buildingId,
        company: g.company,
        unitId: t.unitId,
        year: t.year,
        month: t.month,
      });
      invoiceId = r.invoiceId;
      label = r.label;
    }
    const s = await sendInvoice({ actor: actorOf(g.user), invoiceId });
    refresh(t.buildingId);
    return { to: s.to, label };
  } catch (err) {
    refresh(t.buildingId);
    return { error: message(err) };
  }
}

export async function startBulkAction(
  t: Target & { send: boolean },
): Promise<{ error?: string; progress?: BulkProgress }> {
  const g = await guard(t, true);
  if ("error" in g) return g;
  if (t.send && !emailConfigured(g.company.senderEmail))
    return {
      error: `El. pašto siuntimas nesukonfigūruotas: ${emailSetupHint(g.company.senderEmail)}.`,
    };
  const progress = await startBulk({
    actor: actorOf(g.user),
    buildingId: t.buildingId,
    company: g.company,
    year: t.year,
    month: t.month,
    send: t.send,
  });
  return { progress };
}

export async function bulkProgressAction(
  t: Target,
): Promise<{ error?: string; progress?: BulkProgress | null }> {
  const g = await guard(t, false);
  if ("error" in g) return g;
  const progress = bulkProgress(
    bulkKey(t.buildingId, g.company.id, t.year, t.month),
  );
  if (progress?.finishedAt) refresh(t.buildingId);
  return { progress };
}

export async function stopBulkAction(t: Target): Promise<{ error?: string }> {
  const g = await guard(t, true);
  if ("error" in g) return g;
  stopBulk(bulkKey(t.buildingId, g.company.id, t.year, t.month));
  return {};
}
