"use client";
// Explains how a robot's edge agent connects; mock connect/disconnect in demo mode.
import { useBackend, useBackendFleet } from "@/lib/backend/store";
import { BackendRobotForm } from "./backend/robot-form";
import { RobotSetupWizard } from "./backend/robot-setup";
import { useI18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { useState } from "react";
import {
  Plus,
  Plug,
  Unplug,
  Server,
  FlaskConical,
  ShieldCheck,
} from "lucide-react";
import { useGcs } from "@/lib/store";
import { CENTER, type Robot, type VehicleType } from "@/lib/fleet";
import { Badge, Modal, VehicleIcon } from "./ui";
export function RobotConnectionDialog({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const tr = useI18n();
  const dialog = useGcs((s) => s.robotDialog);
  const close = useGcs((s) => s.closeRobotDialog);
  const mode = useBackend((s) => s.mode);
  const backendRobots = useBackendFleet();
  const session = useBackend(
    (s) => `${s.apiUrl}:${s.principal?.subject ?? ""}`,
  );
  const mockRobots = useGcs((s) => s.robots);
  const robots = mode === "backend" ? backendRobots : mockRobots;
  if (!dialog) return null;
  return (
    <Modal
      title={tr(dialog === "new" ? "Add robot" : "Robot connection")}
      onClose={close}
    >
      {mode === "backend" ? (
        <BackendRobotConnection
          key={`${dialog}:${session}`}
          robot={robots.find((r) => r.id === dialog)}
          notify={notify}
        />
      ) : (
        <RobotForm
          key={dialog}
          robot={robots.find((r) => r.id === dialog)}
          notify={notify}
        />
      )}
    </Modal>
  );
}
function BackendRobotConnection({
  robot,
  notify,
}: {
  robot?: Robot;
  notify: (message: string) => void;
}) {
  const tr = useI18n();
  const [setup, setSetup] = useState(!robot);
  return setup ? (
    <RobotSetupWizard initialRobotId={robot?.id} notify={notify} />
  ) : (
    <>
      <button
        className="button full"
        type="button"
        onClick={() => setSetup(true)}
      >
        {tr("Open setup wizard")}
      </button>
      <BackendRobotForm robot={robot} notify={notify} />
    </>
  );
}
function RobotForm({
  robot,
  notify,
}: {
  robot?: Robot;
  notify: (message: string) => void;
}) {
  const tr = useI18n();
  const [type, setType] = useState<VehicleType>(robot?.type ?? "UGV");
  const [id, setId] = useState(robot?.id ?? "");
  const [name, setName] = useState(robot?.name ?? "");
  const [model, setModel] = useState(robot?.model ?? "");
  const [transport, setTransport] = useState<"simulator" | "edge">(
    robot?.connection?.transport ?? "simulator",
  );
  const [endpoint, setEndpoint] = useState(robot?.connection?.endpoint ?? "");
  const [adapter, setAdapter] = useState(robot?.adapter ?? "ROS 2");
  const [camera, setCamera] = useState(robot?.camera ?? true);
  const [mission, setMission] = useState(robot?.mission ?? true);
  const [error, setError] = useState("");
  function save(connect = false) {
    if (!/^[a-z0-9][a-z0-9_-]{2,47}$/.test(id.trim())) {
      setError(
        "Use 3–48 lowercase letters, numbers, hyphens or underscores for Robot ID.",
      );
      return;
    }
    if (!name.trim() || !model.trim()) {
      setError("Enter a robot name and model.");
      return;
    }
    if (transport === "edge") {
      try {
        const url = new URL(endpoint);
        if (
          !["https:", "http:", "wss:", "ws:"].includes(url.protocol) ||
          url.username ||
          url.password
        )
          throw new Error();
      } catch {
        setError(
          "Enter a valid HTTP(S) or WS(S) gateway URL without embedded credentials.",
        );
        return;
      }
    }
    const online = connect && transport === "simulator";
    const data: Robot = {
      ...robot,
      id: id.trim(),
      name: name.trim(),
      model: model.trim(),
      type,
      adapter,
      color:
        type === "USV" ? "#c7a1fc" : type === "UAV" ? "#f4ba65" : "#b5ed75",
      position: robot?.position ?? [CENTER[0] + 0.001, CENTER[1] - 0.001],
      battery: online ? robot?.battery || 100 : 0,
      status: online ? "online" : "offline",
      mode: online ? "HOLD" : "OFFLINE",
      speed: 0,
      heading: robot?.heading ?? 0,
      camera,
      mission,
      lastSeen: online ? "< 1s ago" : "Not connected",
      connection: {
        transport,
        endpoint: transport === "edge" ? endpoint.trim() : "",
      },
    };
    const store = useGcs.getState();
    if (robot) store.updateRobot(robot.id, data);
    else {
      const message = store.addRobot(data);
      if (message) {
        setError(message);
        return;
      }
    }
    store.addEvent(
      online
        ? "Simulator connected."
        : transport === "edge"
          ? "Gateway configuration saved. Backend connection is not active."
          : "Robot saved. Open Connection to connect the simulator.",
      data.name,
      online ? "success" : "info",
    );
    store.closeRobotDialog();
    if (online) notify("Simulator connected.");
    else
      toast.info(
        transport === "edge"
          ? "Gateway configuration saved. Backend connection is not active."
          : "Robot saved. Open Connection to connect the simulator.",
      );
  }
  return (
    <form
      className="robot-form"
      onSubmit={(event) => {
        event.preventDefault();
        save(false);
      }}
    >
      <div className="vehicle-type-picker" aria-label={tr("Vehicle type")}>
        {(["UGV", "USV", "UAV"] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={type === value}
            className={type === value ? "selected" : ""}
            onClick={() => setType(value)}
          >
            <VehicleIcon type={value} />
            <b>{value}</b>
            <span>
              {value === "UGV"
                ? tr("Ground")
                : value === "USV"
                  ? tr("Surface")
                  : tr("Air")}
            </span>
          </button>
        ))}
      </div>
      <div className="form-grid">
        <label className="field-label">
          {tr("ROBOT ID")}
          <input
            required
            pattern="[a-z0-9][a-z0-9_-]{2,47}"
            maxLength={48}
            placeholder={tr("ugv-004")}
            value={id}
            readOnly={!!robot}
            onChange={(e) => setId(e.target.value)}
            aria-label={tr("Robot ID")}
          />
        </label>
        <label className="field-label">
          {tr("ROBOT NAME")}
          <input
            required
            maxLength={40}
            placeholder={tr("EXPLORER")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label={tr("Robot name")}
          />
        </label>
        <label className="field-label">
          {tr("MODEL")}
          <input
            required
            maxLength={80}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            aria-label={tr("Robot model")}
          />
        </label>
        <label className="field-label">
          {tr("ADAPTER")}
          <select
            value={adapter}
            onChange={(e) => setAdapter(e.target.value)}
            aria-label={tr("Robot adapter")}
          >
            {[
              ...new Set([
                adapter,
                "ROS 2",
                "MAVLink · PX4",
                "MAVLink · ArduPilot",
                "Custom adapter",
              ]),
            ].map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="capability-inputs">
        <label>
          <input
            type="checkbox"
            checked={camera}
            onChange={(e) => setCamera(e.target.checked)}
          />
          {tr("Camera")}
        </label>
        <label>
          <input
            type="checkbox"
            checked={mission}
            onChange={(e) => setMission(e.target.checked)}
          />
          {tr("Waypoint missions")}
        </label>
      </div>
      <h3 className="connection-heading">
        <Plug size={16} />
        {tr("Connection")}
      </h3>
      <div className="transport-picker">
        <button
          type="button"
          aria-pressed={transport === "simulator"}
          className={transport === "simulator" ? "selected" : ""}
          onClick={() => setTransport("simulator")}
        >
          <FlaskConical size={16} />
          {tr("Simulator")}
        </button>
        <button
          type="button"
          aria-pressed={transport === "edge"}
          className={transport === "edge" ? "selected" : ""}
          onClick={() => setTransport("edge")}
        >
          <Server size={16} />
          {tr("Edge Gateway")}
        </button>
      </div>
      {transport === "edge" ? (
        <>
          <label className="field-label">
            {tr("GATEWAY URL")}
            <input
              type="url"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder={tr("https://your-gateway.example")}
              aria-label={tr("Gateway URL")}
              required
            />
          </label>
          <div className="connection-explainer">
            <ShieldCheck size={17} />
            <p>
              {tr(
                "Configuration only. The browser connects through your backend gateway; MAVLink UDP, serial and ROS 2 adapters run on the robot edge agent. No live connection is made in this mock workspace.",
              )}
            </p>
          </div>
        </>
      ) : (
        <div className="connection-explainer">
          <FlaskConical size={17} />
          <p>
            {tr(
              "Use a local simulator to preview this robot in the fleet, map and telemetry panels. No hardware is connected.",
            )}
          </p>
        </div>
      )}
      {robot && (
        <div className="detail-row">
          <span>{tr("Current status")}</span>
          <Badge tone={robot.status === "online" ? "green" : "muted"}>
            {robot.status === "online" ? tr("Connected") : tr("Disconnected")}
          </Badge>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {tr(error)}
        </p>
      )}
      <div className="robot-form-actions">
        {robot?.status === "online" && (
          <button
            type="button"
            className="button"
            onClick={() => {
              const store = useGcs.getState();
              store.updateRobot(robot.id, {
                status: "offline",
                mode: "OFFLINE",
                speed: 0,
                battery: 0,
                lastSeen: "Disconnected",
                connection: {
                  transport,
                  endpoint: transport === "edge" ? endpoint : "",
                },
              });
              store.addEvent("Simulator disconnected.", robot.name);
              store.closeRobotDialog();
              toast.info("Simulator disconnected.");
            }}
          >
            <Unplug size={13} />
            {tr("Disconnect")}
          </button>
        )}
        <button type="submit" className="button">
          {robot ? (
            tr("Save configuration")
          ) : (
            <>
              <Plus size={13} />
              {tr("Add robot")}
            </>
          )}
        </button>
        {transport === "simulator" && (
          <button
            type="button"
            className="button primary"
            onClick={() => save(true)}
          >
            <Plug size={13} />
            {robot ? tr("Connect simulator") : tr("Add & connect simulator")}
          </button>
        )}
      </div>
    </form>
  );
}
