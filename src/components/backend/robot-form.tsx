"use client";
import { useState } from "react";
import { useBackend, usePermission, putRobot } from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import type { Robot } from "@/lib/fleet";
import { Badge } from "../ui";
export function BackendRobotForm({
  robot,
  notify,
}: {
  robot?: Robot;
  notify: (message: string) => void;
}) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const raw = useBackend((s) => (robot ? s.registry[robot.id] : undefined));
  const principal = useBackend((s) => s.principal);
  const canCreate = usePermission("robot.create");
  // Members register robots (and own them); only the owner edits one.
  const manage = robot
    ? !!raw && !!principal && raw.ownerSubject === principal.subject
    : canCreate;
  const [id, setId] = useState(robot?.id ?? "");
  const [name, setName] = useState(robot?.name ?? "");
  const [type, setType] = useState(raw?.vehicleType ?? 1);
  const [model, setModel] = useState(robot?.model ?? "");
  const [site, setSite] = useState(raw?.site ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="robot-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!manage || !api) return;
        setBusy(true);
        setError("");
        try {
          const input = { robotId: id, displayName: name, model, site };
          const result = robot
            ? await api.fleet.updateRobot({ ...input, tags: raw?.tags ?? [] })
            : await api.fleet.registerRobot({ ...input, vehicleType: type });
          if (result.robot) putRobot(result.robot);
          useGcs.getState().closeRobotDialog();
          notify("Backend robot registry saved.");
        } catch (e) {
          setError(apiError(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="connection-explainer">
        <p>
          {tr(
            "The edge agent connects outbound to backend messaging. Browsers do not open MAVLink UDP, serial, or ROS 2 directly. NATS credentials are provisioned separately; never paste them here.",
          )}
        </p>
      </div>
      {robot && (
        <div className="detail-row">
          <span>{tr("Current status")}</span>
          <Badge>{tr(robot.status)}</Badge>
        </div>
      )}
      <div className="form-grid">
        <label className="field-label">
          {tr("ROBOT ID")}
          <input
            required
            pattern="[a-z0-9][a-z0-9-]{1,62}"
            maxLength={63}
            value={id}
            readOnly={!!robot || !manage}
            onChange={(e) => setId(e.target.value)}
            aria-label={tr("Robot ID")}
          />
        </label>
        <label className="field-label">
          {tr("ROBOT NAME")}
          <input
            required
            value={name}
            readOnly={!manage}
            onChange={(e) => setName(e.target.value)}
            aria-label={tr("Robot name")}
          />
        </label>
        <label className="field-label">
          {tr("Vehicle type")}
          <select
            disabled={!!robot || !manage}
            value={type}
            onChange={(e) => setType(Number(e.target.value))}
          >
            <option value={1}>UGV</option>
            <option value={2}>USV</option>
            <option value={3}>UAV</option>
          </select>
        </label>
        <label className="field-label">
          {tr("MODEL")}
          <input
            value={model}
            readOnly={!manage}
            onChange={(e) => setModel(e.target.value)}
            aria-label={tr("Robot model")}
          />
        </label>
        <label className="field-label">
          {tr("Site")}
          <input
            value={site}
            readOnly={!manage}
            onChange={(e) => setSite(e.target.value)}
          />
        </label>
      </div>
      {!robot && manage && (
        <p className="small muted">
          {tr(
            "You will own this robot. Share it with other users from its panel.",
          )}
        </p>
      )}
      {!manage && (
        <p className="small muted">
          {tr(
            robot
              ? "Only the robot's owner can change its configuration."
              : "Your account has read-only access to this registry.",
          )}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {manage && (
        <button className="button primary full" type="submit" disabled={busy}>
          {tr(robot ? "Save configuration" : "Add robot")}
        </button>
      )}
    </form>
  );
}
