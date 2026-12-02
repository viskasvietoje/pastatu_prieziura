"use client";

import { useState } from "react";
import { toggleRolePermissionAction } from "@/lib/actions/role-actions";
import { PERMISSION_KEYS, PERMISSION_LABELS, type PermissionKey } from "@/lib/permissions";

export type RoleRow = { id: string; name: string; isSystem: boolean } & Record<PermissionKey, boolean>;

export function RolesManager({ roles }: { roles: RoleRow[] }) {
  const [selectedId, setSelectedId] = useState(roles[0]?.id ?? "");
  const [localRoles, setLocalRoles] = useState(roles);
  const [notice, setNotice] = useState("Pasirinkite rolę ir pažymėkite leidimus");

  const selected = localRoles.find((r) => r.id === selectedId) ?? localRoles[0];

  async function toggle(permission: PermissionKey) {
    if (!selected || selected.isSystem) return;
    const nextValue = !selected[permission];

    setLocalRoles((prev) =>
      prev.map((r) => (r.id === selected.id ? { ...r, [permission]: nextValue } : r))
    );
    setNotice("Yra pakeitimų");

    const result = await toggleRolePermissionAction(selected.id, permission, nextValue);
    if (result.error) {
      setLocalRoles((prev) =>
        prev.map((r) => (r.id === selected.id ? { ...r, [permission]: !nextValue } : r))
      );
      setNotice(result.error);
    } else {
      setNotice("✓ Rolė išsaugota");
    }
  }

  if (!selected) {
    return <div className="muted">Dar nėra sukurtų rolių.</div>;
  }

  return (
    <div className="panel spaced">
      <div className="panel-title">
        <h3>Rolės nustatymai</h3>
        <select
          aria-label="Rolė"
          value={selectedId}
          onChange={(e) => {
            setSelectedId(e.target.value);
            setNotice("Pasirinkite rolę ir pažymėkite leidimus");
          }}
        >
          {localRoles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </div>

      {selected.isSystem && (
        <div className="permission">
          <span className="muted">
            Administratoriaus rolė visada turi visas teises ir negali būti redaguojama.
          </span>
        </div>
      )}

      {PERMISSION_KEYS.map((key) => (
        <label className="permission" key={key} style={{ cursor: selected.isSystem ? "default" : "pointer" }}>
          <span>{PERMISSION_LABELS[key]}</span>
          <input
            type="checkbox"
            checked={selected[key]}
            disabled={selected.isSystem}
            onChange={() => toggle(key)}
          />
        </label>
      ))}

      <div className="foot">
        <span className="notice" role="status">
          {notice}
        </span>
      </div>
    </div>
  );
}
