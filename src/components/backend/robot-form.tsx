"use client";
// Register / edit robot form.
import { useEffect, useRef, useState } from "react";
import { useBackend, usePermission, putRobot } from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { useGcs } from "@/lib/store";
import { useI18n } from "@/lib/i18n";
import type { Robot } from "@/lib/fleet";
import { Badge } from "../ui";
import type { Robot as ApiRobot } from "@/gen/orgcs/api/v1/fleet_service_pb";
import { toast } from "@/lib/toast";
import { CarFront, Dog, Plane, ShipWheel } from "lucide-react";

const vehicleTypes = [
  { value: 1, name: "UGV", description: "Ground vehicle", Icon: CarFront },
  { value: 2, name: "USV", description: "Surface vessel", Icon: ShipWheel },
  { value: 3, name: "UAV", description: "Aircraft", Icon: Plane },
  {
    value: 4,
    name: "Quadruped",
    description: "Robot dog / 4-legged",
    Icon: Dog,
  },
] as const;
export function BackendRobotForm({
  robot,
  notify,
  onRegistered,
  onVehicleTypeChange,
}: {
  robot?: Robot;
  notify: (message: string) => void;
  onRegistered?: (robot: ApiRobot) => void;
  onVehicleTypeChange?: (vehicleType: number) => void;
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
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  return (
    <form
      className="robot-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!manage || !api || request.current) return;
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setError("");
        try {
          const input = { robotId: id, displayName: name, model, site };
          const result = robot
            ? await api.fleet.updateRobot(
                { ...input, tags: raw?.tags ?? [] },
                { signal: controller.signal },
              )
            : await api.fleet.registerRobot(
                { ...input, vehicleType: type },
                { signal: controller.signal },
              );
          if (
            controller.signal.aborted ||
            useBackend.getState().api !== api ||
            useBackend.getState().principal !== principal
          )
            return;
          if (!result.robot) throw new Error("Robot response is missing.");
          if (result.robot) putRobot(result.robot);
          if (!robot) toast.success("Robot added.");
          if (!robot && onRegistered) {
            onRegistered(result.robot);
            return;
          }
          useGcs.getState().closeRobotDialog();
          notify("Backend robot registry saved.");
        } catch (e) {
          if (!controller.signal.aborted) {
            const message = apiError(e);
            setError(message);
            toast.error({
              title: robot
                ? "Could not save robot changes."
                : "Could not add robot.",
              detail: message,
            });
          }
        } finally {
          request.current = null;
          if (!controller.signal.aborted) setBusy(false);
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
      <fieldset className="setup-fields" disabled={busy}>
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
          {!robot && (
            <div className="vehicle-type-field">
              <span className="field-label">{tr("Vehicle type")}</span>
              <div
                className="vehicle-type-picker backend-vehicle-types"
                role="radiogroup"
                aria-label={tr("Vehicle type")}
              >
                {vehicleTypes.map(({ value, name, description, Icon }) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={type === value}
                    className={type === value ? "selected" : ""}
                    disabled={!manage}
                    onClick={() => {
                      setType(value);
                      onVehicleTypeChange?.(value);
                    }}
                  >
                    <Icon aria-hidden="true" size={22} strokeWidth={1.7} />
                    <b>{tr(name)}</b>
                    <span>{tr(description)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {robot && (
            <label className="field-label">
              {tr("Vehicle type")}
              <select disabled value={type} aria-label={tr("Vehicle type")}>
                {vehicleTypes.map(({ value, name }) => (
                  <option key={value} value={value}>
                    {tr(name)}
                  </option>
                ))}
              </select>
            </label>
          )}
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
      </fieldset>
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
