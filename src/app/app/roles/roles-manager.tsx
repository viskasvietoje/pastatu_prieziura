"use client";

import { useState, useTransition } from "react";
import {
  createRoleAction,
  deleteRoleAction,
  renameRoleAction,
  toggleRolePermissionAction,
} from "@/lib/actions/role-actions";
import { PERMISSION_GROUPS, PERMISSION_KEYS, PERMISSION_LABELS, type PermissionKey, type Permissions } from "@/lib/permissions";
import { EditIcon, PlusIcon, TrashIcon } from "@/components/icons";

export type RoleRow = { id: string; name: string; isSystem: boolean; users: number } & Permissions;

const pick = (r: RoleRow) => Object.fromEntries(PERMISSION_KEYS.map((k) => [k, r[k]])) as Permissions;

export function RolesManager({ roles: initial, ownRoleId }: { roles: RoleRow[]; ownRoleId: string }) {
  const [roles, setRoles] = useState(initial);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [pending, startTransition] = useTransition();
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [newName, setNewName] = useState("");
  const [copyFrom, setCopyFrom] = useState("");

  const say = (text: string, error = false) => setNotice({ text, error });

  function toggle(role: RoleRow, key: PermissionKey) {
    if (role.isSystem) return;
    const value = !role[key];
    if (role.id === ownRoleId && key === "canManageRoles" && !value) {
      if (!confirm("Tai jūsų pačių rolė: išjungus šią teisę, nebegalėsite valdyti rolių. Tęsti?")) return;
    }
    const before = pick(role);
    setRoles((rs) => rs.map((r) => (r.id === role.id ? { ...r, [key]: value } : r)));
    startTransition(async () => {
      const res = await toggleRolePermissionAction(role.id, key, value);
      if (res.error || !res.permissions) {
        setRoles((rs) => rs.map((r) => (r.id === role.id ? { ...r, ...before } : r)));
        say(res.error ?? "Nepavyko išsaugoti.", true);
        return;
      }
      const after = res.permissions;
      setRoles((rs) => rs.map((r) => (r.id === role.id ? { ...r, ...after } : r)));
      const also = PERMISSION_KEYS.filter((k) => k !== key && before[k] !== after[k]);
      say(
        `✓ „${role.name}": ${PERMISSION_LABELS[key]} — ${value ? "įjungta" : "išjungta"}` +
          (also.length ? `; kartu ${value ? "įjungta" : "išjungta"}: ${also.map((k) => PERMISSION_LABELS[k]).join(", ")}` : "")
      );
    });
  }

  function create(e: React.FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    startTransition(async () => {
      const res = await createRoleAction(name, copyFrom || null);
      if (res.error || !res.roleId || !res.permissions) {
        say(res.error ?? "Nepavyko sukurti rolės.", true);
        return;
      }
      setRoles((rs) => [...rs, { id: res.roleId!, name, isSystem: false, users: 0, ...res.permissions! }]);
      setNewName("");
      say(`✓ Sukurta rolė „${name}". Pažymėkite jos teises lentelėje.`);
    });
  }

  function rename(e: React.FormEvent) {
    e.preventDefault();
    if (!renaming) return;
    const { id, name } = renaming;
    startTransition(async () => {
      const res = await renameRoleAction(id, name);
      if (res.error) {
        say(res.error, true);
        return;
      }
      setRoles((rs) => rs.map((r) => (r.id === id ? { ...r, name: name.trim().replace(/\s+/g, " ") } : r)));
      setRenaming(null);
      say("✓ Rolė pervadinta");
    });
  }

  function remove(role: RoleRow) {
    if (!confirm(`Ištrinti rolę „${role.name}"?`)) return;
    startTransition(async () => {
      const res = await deleteRoleAction(role.id);
      if (res.error) {
        say(res.error, true);
        return;
      }
      setRoles((rs) => rs.filter((r) => r.id !== role.id));
      say(`✓ Rolė „${role.name}" ištrinta`);
    });
  }

  return (
    <>
      <form className="panel spaced role-new" onSubmit={create}>
        <div className="panel-title">
          <h3>Nauja rolė</h3>
        </div>
        <div className="role-new-fields">
          <label>
            <span>Pavadinimas</span>
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="pvz. Buhalterė" maxLength={60} />
          </label>
          <label>
            <span>Teisės</span>
            <select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
              <option value="">be teisių (pažymėsite patys)</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  kaip „{r.name}“
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn primary" disabled={pending || !newName.trim()}>
            <PlusIcon /> Sukurti
          </button>
        </div>
      </form>

      <div className="panel spaced">
        <div className="panel-title">
          <h3>Teisės</h3>
          <span className={`notice ${notice?.error ? "error" : ""}`} role="status">
            {notice?.text ?? "Pažymėkite, ką rolė gali daryti — išsaugoma iškart"}
          </span>
        </div>
        <div className="scroll">
          <table className="roles-matrix">
            <thead>
              <tr>
                <th>Teisė</th>
                {roles.map((r) => (
                  <th key={r.id} className="role-col">
                    {renaming?.id === r.id ? (
                      <form onSubmit={rename} className="role-rename">
                        <input
                          autoFocus
                          aria-label="Naujas pavadinimas"
                          value={renaming.name}
                          maxLength={60}
                          onChange={(e) => setRenaming({ id: r.id, name: e.target.value })}
                          onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
                        />
                        <button type="submit" className="btn small primary" disabled={pending}>
                          OK
                        </button>
                      </form>
                    ) : (
                      <div className="role-head">
                        <strong>{r.name}</strong>
                        <span className="muted">
                          {r.users} vart.{r.isSystem ? " · visos teisės" : ""}
                        </span>
                        {!r.isSystem && (
                          <span className="role-tools">
                            <button type="button" className="icon-btn" title="Pervadinti" aria-label={`Pervadinti ${r.name}`} onClick={() => setRenaming({ id: r.id, name: r.name })}>
                              <EditIcon />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              title={r.users ? "Rolę turi vartotojai — pirmiausia priskirkite jiems kitą" : "Ištrinti"}
                              aria-label={`Ištrinti ${r.name}`}
                              disabled={pending}
                              onClick={() => remove(r)}
                            >
                              <TrashIcon />
                            </button>
                          </span>
                        )}
                      </div>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            {PERMISSION_GROUPS.map((g) => (
              <tbody key={g.title}>
                <tr className="perm-group">
                  <td colSpan={roles.length + 1}>{g.title}</td>
                </tr>
                {g.items.map((p) => (
                  <tr key={p.key}>
                    <td className="perm-name">
                      <div>{p.label}</div>
                      <div className="muted">{p.hint}</div>
                    </td>
                    {roles.map((r) => (
                      <td key={r.id} className="role-col">
                        <input
                          type="checkbox"
                          aria-label={`${r.name}: ${p.label}`}
                          checked={r[p.key]}
                          disabled={r.isSystem}
                          title={r.isSystem ? "Administratorius visada turi visas teises" : undefined}
                          onChange={() => toggle(r, p.key)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </div>
    </>
  );
}
