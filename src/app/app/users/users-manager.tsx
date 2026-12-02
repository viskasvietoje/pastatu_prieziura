"use client";

import { useMemo, useState } from "react";
import { updateUserAccessAction } from "@/lib/actions/user-actions";

export type UserRow = {
  id: string;
  name: string;
  email: string;
  roleId: string;
  roleName: string;
  status: "ACTIVE" | "INVITED" | "DISABLED";
  buildingIds: string[];
};

export function UsersManager({
  users,
  roles,
  buildings,
  canEdit,
}: {
  users: UserRow[];
  roles: { id: string; name: string }[];
  buildings: { id: string; name: string }[];
  canEdit: boolean;
}) {
  const [selectedId, setSelectedId] = useState(users[0]?.id ?? null);
  const [draftRoleId, setDraftRoleId] = useState(users[0]?.roleId ?? "");
  const [draftBuildings, setDraftBuildings] = useState<string[]>(users[0]?.buildingIds ?? []);
  const [notice, setNotice] = useState("Pakeitimai įsigalioja iškart");
  const [pending, setPending] = useState(false);

  const selected = useMemo(() => users.find((u) => u.id === selectedId) ?? null, [users, selectedId]);

  function select(u: UserRow) {
    setSelectedId(u.id);
    setDraftRoleId(u.roleId);
    setDraftBuildings(u.buildingIds);
    setNotice("Pakeitimai įsigalioja iškart");
  }

  function toggleBuilding(id: string) {
    setDraftBuildings((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function handleSave() {
    if (!selected) return;
    setPending(true);
    const result = await updateUserAccessAction(selected.id, draftRoleId, draftBuildings);
    setPending(false);
    setNotice(result.error ?? "✓ Teisės išsaugotos");
  }

  return (
    <>
      <div className="panel spaced">
        <div className="panel-title">
          <h3>Vartotojų sąrašas</h3>
        </div>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Vartotojas</th>
                <th>Rolė</th>
                <th>Objektai</th>
                <th>Statusas</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>
                    <strong>{u.name}</strong>
                    <div className="muted">{u.email}</div>
                  </td>
                  <td>
                    <span className="role-badge">{u.roleName}</span>
                  </td>
                  <td>{u.buildingIds.length}</td>
                  <td>
                    <span className={`pill ${u.status === "ACTIVE" ? "ok" : "pending"}`}>
                      {u.status === "ACTIVE" ? "Aktyvus" : "Pakviestas"}
                    </span>
                  </td>
                  <td>
                    {canEdit && (
                      <button
                        className={`btn small ${u.id === selectedId ? "primary" : ""}`}
                        type="button"
                        onClick={() => select(u)}
                      >
                        Valdyti
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {canEdit && selected && (
        <div className="panel">
          <div className="panel-title">
            <h3>{selected.name}</h3>
            <select
              aria-label="Vartotojo rolė"
              value={draftRoleId}
              onChange={(e) => setDraftRoleId(e.target.value)}
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <div className="permission">
            <strong>Priskirti objektai</strong>
            <span className="muted">Suteikti prieigą</span>
          </div>
          {buildings.map((b) => (
            <label className="permission" key={b.id} style={{ cursor: "pointer" }}>
              <div>
                <strong>{b.name}</strong>
              </div>
              <input
                type="checkbox"
                checked={draftBuildings.includes(b.id)}
                onChange={() => toggleBuilding(b.id)}
              />
            </label>
          ))}
          <div className="foot">
            <span className="notice" role="status">
              {notice}
            </span>
            <button className="btn primary" type="button" onClick={handleSave} disabled={pending}>
              {pending ? "Saugoma…" : "Išsaugoti teises"}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
