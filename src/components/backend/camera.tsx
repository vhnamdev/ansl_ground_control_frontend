"use client";
// Live camera player for a backend robot (LiveKit), with LIVE/FROZEN detection.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
} from "react";
import { Camera, GripVertical, VideoOff } from "lucide-react";
import { useBackend } from "@/lib/backend/store";
import { gcsPreferences } from "@/lib/gcs-preferences";
import { apiError } from "@/lib/backend/api";
import { useI18n } from "@/lib/i18n";
import { Badge } from "../ui";
import { toast } from "@/lib/toast";
export function BackendCamera({
  robotId,
  dragHandleProps,
}: {
  robotId: string;
  dragHandleProps?: HTMLAttributes<HTMLDivElement>;
}) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const principal = useBackend((s) => s.principal);
  const robot = useBackend((s) => s.registry[robotId]);
  const configuration = useBackend((s) => s.gcsConfigurations[robotId]);
  const cameraCapabilityCount = robot?.capabilities?.cameras.length ?? 0;
  const preferred = gcsPreferences(robot, configuration).preferredCameraId;
  const [listing, setListing] = useState<{
    api: typeof api;
    robotId: string;
    items: { id: string; name: string }[];
  }>();
  const cameras =
    listing?.api === api && listing?.robotId === robotId ? listing.items : [];
  const cameraKey = `${robotId}:${preferred}`;
  const [choice, setChoice] = useState<{ key: string; id: string }>();
  const camera =
    cameras.find((c) => choice?.key === cameraKey && c.id === choice.id)?.id ??
    cameras.find((c) => c.id === preferred)?.id ??
    cameras[0]?.id ??
    "";
  const [status, setStatus] = useState("Waiting for camera");
  const [error, setError] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const lastToastError = useRef("");
  const reportError = useCallback(
    (error: unknown) => {
      const message = apiError(error);
      setError(message);
      if (lastToastError.current !== message) {
        lastToastError.current = message;
        toast.error(
          { title: "Camera stream unavailable.", detail: message },
          `camera-${robotId}`,
        );
      }
    },
    [robotId],
  );
  useEffect(() => {
    if (!api || !principal?.permissions.includes("media.view")) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function loadCameras() {
      try {
        const result = await api!.media.listCameras(
          { robotId },
          { signal: controller.signal },
        );
        const items = result.cameras
          .filter((c) => c.descriptor)
          .map((c) => ({
            id: c.descriptor!.cameraId,
            name: c.descriptor!.name || c.descriptor!.cameraId,
          }));
        if (controller.signal.aborted) return;
        setError("");
        lastToastError.current = "";
        setListing({ api, robotId, items });
        if (!items.length) timer = setTimeout(loadCameras, 3000);
      } catch (e) {
        if (controller.signal.aborted) return;
        reportError(e);
        timer = setTimeout(loadCameras, 3000);
      }
    }
    void loadCameras();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, robotId, principal, cameraCapabilityCount, reportError]);
  useEffect(() => {
    if (!api || !camera || !video.current) return;
    let cancelled = false;
    let room: import("livekit-client").Room | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frameId: number | undefined;
    let lastFrame = 0;
    const controller = new AbortController();
    const element = video.current;
    const supportsFrameCallbacks =
      typeof element.requestVideoFrameCallback === "function";
    const frames = () => {
      if (cancelled) return;
      lastFrame = performance.now();
      frameId = element.requestVideoFrameCallback(frames);
    };
    async function connect() {
      try {
        setStatus("Connecting…");
        setError("");
        lastFrame = 0;
        const session = await api!.media.openCameraSession(
          { robotId, cameraId: camera },
          { signal: controller.signal },
        );
        if (cancelled) return;
        const { Room, RoomEvent, Track } = await import("livekit-client");
        if (cancelled) return;
        await room?.disconnect();
        if (cancelled) return;
        room = new Room({ adaptiveStream: true });
        room.on(
          RoomEvent.TrackSubscribed,
          (track, _publication, participant) => {
            if (cancelled || participant.identity !== session.publisherIdentity)
              return;
            if (track.kind === Track.Kind.Video) {
              track.attach(element);
              void element.play().catch(() => setStatus("Playback blocked"));
            }
          },
        );
        room.on(RoomEvent.Reconnecting, () => setStatus("Reconnecting…"));
        room.on(RoomEvent.Disconnected, () => {
          lastFrame = 0;
          setStatus("Disconnected");
        });
        room.on(RoomEvent.TrackUnsubscribed, (track) => {
          track.detach(element);
          lastFrame = 0;
          setStatus("Waiting for camera");
        });
        await room.connect(session.livekitUrl, session.token);
        if (cancelled) {
          await room.disconnect();
          return;
        }
        setStatus("Waiting for camera");
        lastToastError.current = "";
        const expires = Number(session.expiresAt?.seconds ?? 0n) * 1000;
        timer = setTimeout(
          () => void connect(),
          Math.max(1000, expires - Date.now() - 30000),
        );
      } catch (e) {
        if (!cancelled) {
          reportError(e);
          setStatus("Disconnected");
          timer = setTimeout(() => void connect(), 5000);
        }
      }
    }
    if (supportsFrameCallbacks)
      frameId = element.requestVideoFrameCallback(frames);
    let lastTime = 0;
    const watch = setInterval(() => {
      if (cancelled) return;
      if (!supportsFrameCallbacks && element.currentTime !== lastTime) {
        lastTime = element.currentTime;
        lastFrame = performance.now();
      }
      if (lastFrame)
        setStatus(performance.now() - lastFrame < 2000 ? "LIVE" : "FROZEN");
    }, 500);
    void connect();
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
      clearInterval(watch);
      if (frameId !== undefined) element.cancelVideoFrameCallback(frameId);
      void room?.disconnect();
      element.srcObject = null;
    };
  }, [api, robotId, camera, reportError]);
  return (
    <section className="camera-panel backend-camera">
      <div
        {...dragHandleProps}
        className={`panel-title ${dragHandleProps?.className ?? ""}`}
      >
        <h3>
          <Camera size={14} />
          {tr("Camera feed")}
        </h3>
        <span className="overlay-title-actions">
          {dragHandleProps && (
            <GripVertical className="overlay-grip" size={14} />
          )}
          <Badge tone={status === "LIVE" ? "green" : "muted"}>
            {tr(status)}
          </Badge>
        </span>
      </div>
      <select
        aria-label={tr("Select camera")}
        value={camera}
        onChange={(e) => setChoice({ key: cameraKey, id: e.target.value })}
      >
        {cameras.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <video
        ref={video}
        autoPlay
        muted
        playsInline
        aria-label={tr("Robot camera")}
      />
      {!cameras.length && (
        <div className="inline-notice">
          <VideoOff size={15} />
          {tr("No available camera")}
        </div>
      )}
      {error && <p className="form-error">{error}</p>}
    </section>
  );
}
