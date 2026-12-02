"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteBuildingAction } from "@/lib/actions/building-actions";
import { TrashIcon } from "@/components/icons";

export function DeleteBuildingButton({ buildingId, name }: { buildingId: string; name: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function handleClick(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm(`Pašalinti objektą „${name}"? Kartu bus ištrintos jo patalpos ir rodmenys.`)) {
      return;
    }
    startTransition(async () => {
      const result = await deleteBuildingAction(buildingId);
      if (result.error) {
        setError(result.error);
        alert(result.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <button
      type="button"
      className="object-card-delete"
      onClick={handleClick}
      disabled={isPending}
      aria-label={`Pašalinti objektą ${name}`}
      title={error ?? "Pašalinti objektą"}
    >
      <TrashIcon />
    </button>
  );
}
