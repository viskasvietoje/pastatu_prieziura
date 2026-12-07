"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { updateUserAccountAction } from "@/lib/actions/user-actions";
import { PERMISSION_GROUPS, type PermissionKey } from "@/lib/permissions";
import { CloseIcon } from "@/components/icons";

export type UserRow = {
  id: string;
  name: string;
  email: string;
  roleId: string;
  roleName: string;
  /** The administrator role sees every building. */
  allBuildings: boolean;
  status: "ACTIVE" | "INVITED" | "DISABLED";
  buildingIds: string[];
};
export type RoleOption = {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: PermissionKey[];
};

const STATUS: Record<UserRow["status"], { label: string; cls: string }> = {
  ACTIVE: { label: "Aktyvus", cls: "ok" },
  INVITED: { label: "Pakviestas", cls: "pending" },
  DISABLED: { label: "Išjungtas", cls: "off" },
};

export function UsersManager({
  users,
  roles,
  buildings,
  currentUserId,
  canManageRoles,
}: {
  users: UserRow[];
  roles: RoleOption[];
  buildings: { id: string; name: string }[];
  currentUserId: string;
  canManageRoles: boolean;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = users.find((u) => u.id === openId) ?? null;

  return (
    <>
      <div className="panel">
        <div className="scroll">
          <table className="users-table">
            <thead>
              <tr>
                <th>Vartotojas</th>
                <th>Rolė</th>
                <th>Objektai</th>
                <th>Būsena</th>
                <th aria-label="Veiksmai" />
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr
                  key={u.id}
                  className={`clickable-row${u.status === "DISABLED" ? " user-off" : ""}`}
                  onClick={() => setOpenId(u.id)}
                >
                  <td>
                    <strong>{u.name}</strong>
                    {u.id === currentUserId && (
                      <span className="muted"> (jūs)</span>
                    )}
                    <div className="muted">{u.email}</div>
                  </td>
                  <td>
                    <span className="role-badge">{u.roleName}</span>
                  </td>
                  <td>
                    {u.allBuildings ? (
                      <span className="muted">visi</span>
                    ) : (
                      u.buildingIds.length
                    )}
                  </td>
                  <td>
                    <span className={`pill ${STATUS[u.status].cls}`}>
                      {STATUS[u.status].label}
                    </span>
                  </td>
                  <td className="num">
                    <button
                      type="button"
                      className="btn small"
                      onClick={(e) => (e.stopPropagation(), setOpenId(u.id))}
                    >
                      Valdyti
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {open && (
        <UserDialog
          key={open.id}
          user={open}
          roles={roles}
          buildings={buildings}
          self={open.id === currentUserId}
          canManageRoles={canManageRoles}
          onClose={() => setOpenId(null)}
        />
      )}
    </>
  );
}

const LABEL = Object.fromEntries(
  PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => [i.key, i.label])),
) as Record<PermissionKey, string>;

function UserDialog({
  user,
  roles,
  buildings,
  self,
  canManageRoles,
  onClose,
}: {
  user: UserRow;
  roles: RoleOption[];
  buildings: { id: string; name: string }[];
  self: boolean;
  canManageRoles: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [roleId, setRoleId] = useState(user.roleId);
  const [active, setActive] = useState(user.status !== "DISABLED");
  const [chosen, setChosen] = useState<string[]>(user.buildingIds);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const role = roles.find((r) => r.id === roleId);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggle = (id: string) =>
    setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await updateUserAccountAction(user.id, {
        name,
        email,
        roleId,
        active,
        buildingIds: chosen,
        newPassword: password,
      });
      if (res.error) {
        setError(res.error);
        return;
      }
      router.refresh();
      onClose();
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal account-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ua-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h3 id="ua-title">{user.name}</h3>
            <div className="muted">Paskyros nustatymai</div>
          </div>
          <button
            type="button"
            className="link-btn"
            onClick={onClose}
            aria-label="Uždaryti"
          >
            <CloseIcon />
          </button>
        </div>
        <form onSubmit={save}>
          <section className="account-section">
            <h4>Paskyra</h4>
            <div className="field-grid-2">
              <div className="field">
                <label htmlFor="ua-name">Vardas, pavardė</label>
                <input
                  id="ua-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="ua-email">El. paštas (prisijungimas)</label>
                <input
                  id="ua-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
            </div>
            <label className="switch-row">
              <input
                type="checkbox"
                checked={active}
                disabled={self}
                onChange={(e) => setActive(e.target.checked)}
              />
              <span>
                <strong>Paskyra aktyvi</strong>
                <span className="muted">
                  {" "}
                  — išjungtas vartotojas negali prisijungti
                  {self ? " (savo paskyros išjungti negalima)" : ""}
                </span>
              </span>
            </label>
          </section>

          <section className="account-section">
            <h4>Rolė ir teisės</h4>
            <div className="role-row">
              <select
                aria-label="Rolė"
                value={roleId}
                disabled={self}
                onChange={(e) => setRoleId(e.target.value)}
              >
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              {canManageRoles && (
                <Link href="/app/users?tab=roles" className="btn small">
                  Keisti rolių teises
                </Link>
              )}
            </div>
            {self && (
              <div className="muted small-note">
                Savo rolės pakeisti negalima.
              </div>
            )}
            {role && (
              <div className="role-perms">
                {PERMISSION_GROUPS.map((g) => {
                  const on = g.items.filter((i) =>
                    role.permissions.includes(i.key),
                  );
                  return (
                    <div key={g.title} className="role-perm-group">
                      <span className="role-perm-title">{g.title}</span>
                      <span className="role-perm-chips">
                        {on.length ? (
                          on.map((i) => (
                            <span key={i.key} className="perm-chip">
                              {LABEL[i.key]}
                            </span>
                          ))
                        ) : (
                          <span className="muted small-note">—</span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="account-section">
            <h4>Objektai</h4>
            {role?.isSystem ? (
              <div className="muted">Administratorius mato visus objektus.</div>
            ) : (
              <div className="building-checks">
                {buildings.map((b) => (
                  <label key={b.id}>
                    <input
                      type="checkbox"
                      checked={chosen.includes(b.id)}
                      onChange={() => toggle(b.id)}
                    />
                    {b.name}
                  </label>
                ))}
                {buildings.length === 0 && (
                  <span className="muted">Objektų dar nėra.</span>
                )}
              </div>
            )}
          </section>

          <section className="account-section">
            <h4>Slaptažodis</h4>
            <div className="field">
              <label htmlFor="ua-pass">Naujas slaptažodis</label>
              <input
                id="ua-pass"
                type="password"
                autoComplete="new-password"
                placeholder="Palikite tuščią, jei nekeičiate"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={8}
              />
            </div>
          </section>

          {error && <div className="notice error">{error}</div>}
          <div className="tariff-modal-actions">
            <button type="button" className="btn" onClick={onClose}>
              Atšaukti
            </button>
            <button type="submit" className="btn primary" disabled={pending}>
              {pending ? "Saugoma…" : "Išsaugoti"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
