"use client";
// Robot owner and shares: share, transfer, robot key enrollment and revocation.
import { useState } from "react";
import {
  KeyRound,
  Share2,
  UserRound,
  UserMinus,
  ArrowRightLeft,
} from "lucide-react";
import { useBackend, usePermission, putRobot } from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { AccessLevel } from "@/gen/orgcs/api/v1/fleet_service_pb";
import { useI18n } from "@/lib/i18n";
import { Badge, Modal } from "../ui";
import { toast } from "@/lib/toast";

type Dialog = "share" | "key" | "revokeKey" | "transfer" | null;

/**
 * Who owns a robot and who it is shared with. The owner shares
 * (VIEW, or DRIVE for members) and manages the robot's NATS key; an admin
 * may transfer it and revoke its key. Everything is enforced server-side.
 */
export function RobotOwnership({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const raw = useBackend((s) => s.registry[robotId]);
  const principal = useBackend((s) => s.principal);
  const canShare = usePermission("robot.share");
  const canMaintain = usePermission("fleet.maintain");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [username, setUsername] = useState("");
  const [level, setLevel] = useState<AccessLevel>(AccessLevel.VIEW);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!raw || !principal) return null;
  const owner =
    raw.ownerSubject !== "" && raw.ownerSubject === principal.subject;
  const manage = owner && canShare;
  if (!manage && !canMaintain && !raw.ownerUsername) return null;

  function open(d: Dialog) {
    setDialog(d);
    setUsername("");
    setText("");
    setLevel(AccessLevel.VIEW);
    setError("");
  }
  async function run(fn: () => Promise<{ robot?: typeof raw }>) {
    const action = dialog;
    setBusy(true);
    setError("");
    try {
      const r = await fn();
      if (r.robot) putRobot(r.robot);
      setDialog(null);
      toast.success(
        action === "key"
          ? "Enrollment key saved."
          : action === "revokeKey"
            ? "Enrollment key revoked."
            : "Robot access updated.",
      );
    } catch (e) {
      const message = apiError(e);
      setError(message);
      toast.error({ title: "Could not update robot access.", detail: message });
    } finally {
      setBusy(false);
    }
  }
  const unshare = (name: string) =>
    run(() => api!.fleet.unshareRobot({ robotId, username: name }));

  return (
    <section className="robot-ownership">
      <div className="panel-title">
        <h3>
          <UserRound size={14} />
          {tr("Ownership")}
        </h3>
        {raw.hasKey ? (
          <Badge tone="green">{tr("KEY")}</Badge>
        ) : (
          <Badge>{tr("NO KEY")}</Badge>
        )}
      </div>
      <div className="detail-row">
        <span>{tr("Owner")}</span>
        <b>
          {owner
            ? tr("You own this robot")
            : raw.ownerUsername || tr("No owner (quarantined)")}
        </b>
      </div>
      {(manage || canMaintain) && raw.grants.length > 0 && (
        <ul className="grant-list" aria-label={tr("Shared with")}>
          {raw.grants.map((g) => (
            <li key={g.subject}>
              <span>{g.username}</span>
              <Badge tone={g.level === AccessLevel.DRIVE ? "amber" : undefined}>
                {g.level === AccessLevel.DRIVE ? tr("DRIVE") : tr("VIEW")}
              </Badge>
              {manage && (
                <button
                  className="icon-button"
                  disabled={busy}
                  aria-label={`${tr("Stop sharing with")} ${g.username}`}
                  title={tr("Stop sharing")}
                  onClick={() => void unshare(g.username)}
                >
                  <UserMinus size={13} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && !dialog && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="command-buttons">
        {manage && (
          <button className="button" onClick={() => open("share")}>
            <Share2 size={13} />
            {tr("Share")}
          </button>
        )}
        {manage && (
          <button className="button" onClick={() => open("key")}>
            <KeyRound size={13} />
            {raw.hasKey ? tr("Replace key") : tr("Set key")}
          </button>
        )}
        {(manage || canMaintain) && raw.hasKey && (
          <button className="button" onClick={() => open("revokeKey")}>
            {tr("Revoke key")}
          </button>
        )}
        {canMaintain && (
          <button className="button" onClick={() => open("transfer")}>
            <ArrowRightLeft size={13} />
            {tr("Transfer")}
          </button>
        )}
      </div>
      {dialog === "share" && (
        <Modal title={tr("Share robot")} onClose={() => setDialog(null)}>
          <label className="field-label">
            {tr("Username")}
            <input
              autoFocus
              value={username}
              aria-label={tr("Username")}
              onChange={(e) => setUsername(e.target.value.trim())}
            />
          </label>
          <label className="field-label">
            {tr("Access")}
            <select
              aria-label={tr("Access")}
              value={level}
              onChange={(e) => setLevel(Number(e.target.value))}
            >
              <option value={AccessLevel.VIEW}>{tr("View")}</option>
              <option value={AccessLevel.DRIVE}>
                {tr("Drive (members only)")}
              </option>
            </select>
          </label>
          <p className="small muted">
            {level === AccessLevel.DRIVE
              ? tr(
                  "Drive access works only for members: they can take control, send commands and upload missions.",
                )
              : tr("They see the robot, its telemetry, camera and history.")}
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
              disabled={busy || !username}
              onClick={() =>
                void run(() =>
                  api!.fleet.shareRobot({ robotId, username, level }),
                )
              }
            >
              {tr("Share")}
            </button>
          </div>
        </Modal>
      )}
      {dialog === "key" && (
        <Modal title={tr("Robot key")} onClose={() => setDialog(null)}>
          <p className="small">
            {tr(
              "Paste the robot's public NATS key (starts with U), printed by `orgcs-edge keygen` on the robot. The private seed never leaves the robot. A replaced key is disconnected at once.",
            )}
          </p>
          <label className="field-label">
            {tr("Public key")}
            <input
              autoFocus
              value={text}
              spellCheck={false}
              aria-label={tr("Public key")}
              onChange={(e) => setText(e.target.value.trim())}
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
              disabled={busy || !/^U[A-Z2-7]{55}$/.test(text)}
              onClick={() =>
                void run(() =>
                  api!.fleet.setRobotKey({ robotId, publicNkey: text }),
                )
              }
            >
              {tr("Save key")}
            </button>
          </div>
        </Modal>
      )}
      {dialog === "revokeKey" && (
        <Modal title={tr("Revoke robot key")} onClose={() => setDialog(null)}>
          <p className="small">
            {tr(
              "The robot is disconnected now and cannot reconnect until a new key is set.",
            )}
          </p>
          <label className="field-label">
            {tr("Reason (audited)")}
            <input
              autoFocus
              value={text}
              maxLength={200}
              aria-label={tr("Reason")}
              onChange={(e) => setText(e.target.value)}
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
              disabled={busy || !text.trim()}
              onClick={() =>
                void run(() =>
                  api!.fleet.revokeRobotKey({ robotId, reason: text.trim() }),
                )
              }
            >
              {tr("Revoke key")}
            </button>
          </div>
        </Modal>
      )}
      {dialog === "transfer" && (
        <Modal title={tr("Transfer robot")} onClose={() => setDialog(null)}>
          <p className="small">
            {tr(
              "The new owner must be a member. The current owner loses the robot; existing shares stay.",
            )}
          </p>
          <label className="field-label">
            {tr("New owner (member username)")}
            <input
              autoFocus
              value={username}
              aria-label={tr("New owner")}
              onChange={(e) => setUsername(e.target.value.trim())}
            />
          </label>
          <label className="field-label">
            {tr("Reason (audited)")}
            <input
              value={text}
              maxLength={200}
              aria-label={tr("Reason")}
              onChange={(e) => setText(e.target.value)}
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
              disabled={busy || !username}
              onClick={() =>
                void run(() =>
                  api!.fleet.transferRobot({
                    robotId,
                    newOwnerUsername: username,
                    reason: text.trim(),
                  }),
                )
              }
            >
              {tr("Transfer")}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
