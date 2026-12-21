"use client";
// Admin page: accounts and password reset requests.
import { useCallback, useEffect, useState } from "react";
import { KeyRound, Trash2, UserPlus, RefreshCw } from "lucide-react";
import { useBackend } from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import type {
  User,
  PasswordResetRequest,
} from "@/gen/orgcs/api/v1/user_service_pb";
import { useI18n } from "@/lib/i18n";
import { Badge, Modal } from "../ui";
import { toast } from "@/lib/toast";

const MIN_PASSWORD = 12;
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,31}$/;

type Dialog =
  | { kind: "create" }
  | { kind: "reset"; user: User }
  | { kind: "delete"; user: User }
  | null;

/**
 * Admin account management: members and viewers only;
 * admin accounts are managed in Keycloak. The admin types the password and
 * hands it over in person, so it is not marked temporary. Members can also
 * reset their own password from the sign-in page (email link).
 */
export function UsersView() {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const me = useBackend((s) => s.principal);
  const [users, setUsers] = useState<User[]>([]);
  const [resets, setResets] = useState<PasswordResetRequest[]>([]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [password, setPassword] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    if (!api) return;
    try {
      const [r, q] = await Promise.all([
        api.users.listUsers({}),
        api.users.listPasswordResetRequests({}),
      ]);
      setUsers(
        [...r.users].sort((a, b) => a.username.localeCompare(b.username)),
      );
      setResets(q.requests);
      setError("");
    } catch (e) {
      setError(apiError(e));
    }
  }, [api]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  function open(d: Dialog) {
    setDialog(d);
    setUsername("");
    setEmail("");
    setRole("member");
    setPassword("");
    setConfirmText("");
    setReason("");
    setError("");
  }
  async function run(
    fn: () => Promise<unknown>,
    success = "Account updated.",
    partial = false,
  ) {
    setBusy(true);
    setError("");
    try {
      await fn();
      setDialog(null);
      await load();
      toast.success(success);
    } catch (e) {
      const message = apiError(e);
      if (partial) {
        // The Keycloak delete may have succeeded before the fleet cascade failed.
        setDialog(null);
        await load();
      }
      setError(message);
      toast.error({ title: "Could not update account.", detail: message });
    } finally {
      setBusy(false);
    }
  }
  const createValid =
    USERNAME.test(username) &&
    /^[^\s@]+@[^\s@]+$/.test(email) &&
    password.length >= MIN_PASSWORD;

  return (
    <section className="users-view">
      <div className="registry-toolbar">
        <p className="small muted">
          {tr(
            "Members create and own robots; viewers only see what is shared with them. Admin accounts are managed in Keycloak.",
          )}
        </p>
        <div className="command-buttons">
          <button
            className="button"
            onClick={() => void load()}
            aria-label={tr("Refresh accounts")}
          >
            <RefreshCw size={13} />
          </button>
          <button
            className="button primary"
            onClick={() => open({ kind: "create" })}
          >
            <UserPlus size={13} />
            {tr("New account")}
          </button>
        </div>
      </div>
      {error && !dialog && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <section
        className="reset-requests"
        aria-label={tr("Password reset requests")}
      >
        <h3>{tr("Password reset requests")}</h3>
        <p className="small muted">
          {tr(
            "Approving emails the user a link (valid 1 hour) to set a new password; their current password works until they do. Check the request with the person first.",
          )}
        </p>
        {resets.length === 0 ? (
          <p className="small muted">{tr("No open requests.")}</p>
        ) : (
          <ul className="grant-list">
            {resets.map((r) => (
              <li key={r.requestId}>
                <span>
                  <b>{r.username}</b> · {r.email}
                  {r.requestedAt && (
                    <span className="muted">
                      {" "}
                      ·{" "}
                      {new Date(
                        Number(r.requestedAt.seconds) * 1000,
                      ).toLocaleString()}
                    </span>
                  )}
                </span>
                <button
                  className="button"
                  disabled={busy}
                  aria-label={`${tr("Approve reset for")} ${r.username}`}
                  onClick={() =>
                    void run(
                      () =>
                        api!.users.decidePasswordReset({
                          requestId: r.requestId,
                          approve: true,
                        }),
                      "Password reset approved.",
                    )
                  }
                >
                  {tr("Approve")}
                </button>
                <button
                  className="button danger"
                  disabled={busy}
                  aria-label={`${tr("Reject reset for")} ${r.username}`}
                  onClick={() =>
                    void run(
                      () =>
                        api!.users.decidePasswordReset({
                          requestId: r.requestId,
                          approve: false,
                        }),
                      "Password reset rejected.",
                    )
                  }
                >
                  {tr("Reject")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <table className="users-table">
        <thead>
          <tr>
            <th>{tr("Username")}</th>
            <th>{tr("Email")}</th>
            <th>{tr("Role")}</th>
            <th>{tr("Status")}</th>
            <th aria-label={tr("Actions")} />
          </tr>
        </thead>
        <tbody>
          {users.map((u) => {
            const managed = u.role !== "admin" && u.subject !== me?.subject;
            return (
              <tr key={u.subject}>
                <td>{u.username}</td>
                <td className="muted">{u.email}</td>
                <td>
                  <Badge
                    tone={
                      u.role === "admin"
                        ? "amber"
                        : u.role === "member"
                          ? "green"
                          : undefined
                    }
                  >
                    {tr(u.role.toUpperCase())}
                  </Badge>
                </td>
                <td>{u.enabled ? tr("Active") : tr("Disabled")}</td>
                <td className="row-actions">
                  {managed && (
                    <>
                      <button
                        className="icon-button"
                        aria-label={`${tr("Reset password for")} ${u.username}`}
                        title={tr("Reset password")}
                        onClick={() => open({ kind: "reset", user: u })}
                      >
                        <KeyRound size={14} />
                      </button>
                      <button
                        className="icon-button danger"
                        aria-label={`${tr("Delete")} ${u.username}`}
                        title={tr("Delete account")}
                        onClick={() => open({ kind: "delete", user: u })}
                      >
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
          {users.length === 0 && (
            <tr>
              <td colSpan={5} className="muted">
                {tr("No accounts yet.")}
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {dialog?.kind === "create" && (
        <Modal title={tr("New account")} onClose={() => setDialog(null)}>
          <div className="form-grid">
            <label className="field-label">
              {tr("Username")}
              <input
                autoFocus
                value={username}
                aria-label={tr("Username")}
                autoComplete="off"
                onChange={(e) =>
                  setUsername(e.target.value.trim().toLowerCase())
                }
              />
            </label>
            <label className="field-label">
              {tr("Email")}
              <input
                type="email"
                value={email}
                aria-label={tr("Email")}
                onChange={(e) => setEmail(e.target.value.trim())}
              />
            </label>
            <label className="field-label">
              {tr("Role")}
              <select
                aria-label={tr("Role")}
                value={role}
                onChange={(e) => setRole(e.target.value)}
              >
                <option value="member">
                  {tr("Member: owns and drives robots")}
                </option>
                <option value="viewer">
                  {tr("Viewer: sees shared robots")}
                </option>
              </select>
            </label>
            <label className="field-label">
              {tr("Password")}
              <input
                type="password"
                value={password}
                aria-label={tr("Password")}
                autoComplete="new-password"
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          </div>
          <p className="small muted">
            {tr(
              `At least ${MIN_PASSWORD} characters. Hand it over in person; the email is used for "Forgot password".`,
            )}
          </p>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="robot-form-actions">
            <button className="button" onClick={() => setDialog(null)}>
              {tr("Cancel")}
            </button>
            <button
              className="button primary"
              disabled={busy || !createValid}
              onClick={() =>
                void run(
                  () =>
                    api!.users.createUser({ username, role, email, password }),
                  "Account created.",
                )
              }
            >
              {tr("Create account")}
            </button>
          </div>
        </Modal>
      )}

      {dialog?.kind === "reset" && (
        <Modal title={tr("Reset password")} onClose={() => setDialog(null)}>
          <p className="small">
            {tr("New password for")} <b>{dialog.user.username}</b>.{" "}
            {tr(
              'They can also reset it themselves with "Forgot password" on the sign-in page.',
            )}
          </p>
          <label className="field-label">
            {tr("New password")}
            <input
              autoFocus
              type="password"
              value={password}
              aria-label={tr("New password")}
              autoComplete="new-password"
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="robot-form-actions">
            <button className="button" onClick={() => setDialog(null)}>
              {tr("Cancel")}
            </button>
            <button
              className="button primary"
              disabled={busy || password.length < MIN_PASSWORD}
              onClick={() =>
                void run(
                  () =>
                    api!.users.resetPassword({
                      username: dialog.user.username,
                      password,
                      temporary: false,
                    }),
                  "Password updated.",
                )
              }
            >
              {tr("Set password")}
            </button>
          </div>
        </Modal>
      )}

      {dialog?.kind === "delete" && (
        <Modal title={tr("Delete account")} onClose={() => setDialog(null)}>
          <p className="small">
            {tr(
              "This cannot be undone. Robots it owns are quarantined and lose their key until an admin transfers them; its shares and control leases end now.",
            )}
          </p>
          <label className="field-label">
            {tr("Type the username to confirm")}
            <input
              autoFocus
              value={confirmText}
              aria-label={tr("Type the username to confirm")}
              autoComplete="off"
              onChange={(e) => setConfirmText(e.target.value)}
            />
          </label>
          <label className="field-label">
            {tr("Reason (audited)")}
            <input
              value={reason}
              maxLength={200}
              aria-label={tr("Reason")}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="robot-form-actions">
            <button className="button" onClick={() => setDialog(null)}>
              {tr("Cancel")}
            </button>
            <button
              className="button danger"
              disabled={busy || confirmText !== dialog.user.username}
              onClick={() =>
                void run(
                  () =>
                    api!.users.deleteUser({
                      username: dialog.user.username,
                      reason: reason.trim(),
                    }),
                  "Account deleted.",
                  true,
                )
              }
            >
              {tr("Delete account")}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
