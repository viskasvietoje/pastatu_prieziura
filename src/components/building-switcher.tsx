"use client";

import { useRouter } from "next/navigation";

export function BuildingSwitcher({
  buildings,
  currentId,
  segment,
}: {
  buildings: { id: string; name: string }[];
  currentId: string;
  segment: "rooms" | "readings";
}) {
  const router = useRouter();

  return (
    <select
      aria-label="Objektas"
      value={currentId}
      onChange={(e) => router.push(`/app/objects/${e.target.value}/${segment}`)}
    >
      {buildings.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
        </option>
      ))}
    </select>
  );
}
