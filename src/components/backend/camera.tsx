"use client";
import { useEffect, useRef, useState } from "react";
import { Camera, VideoOff } from "lucide-react";
import { useBackend } from "@/lib/backend/store";
import { apiError } from "@/lib/backend/api";
import { useI18n } from "@/lib/i18n";
import { Badge } from "../ui";
export function BackendCamera({ robotId }: { robotId: string }) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const principal = useBackend((s) => s.principal);
  const [cameras, setCameras] = useState<{ id: string; name: string }[]>([]);
  const [camera, setCamera] = useState("");
  const [status, setStatus] = useState("Waiting for camera");
  const [error, setError] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!api || !principal?.permissions.includes("media.view")) return;
    const controller = new AbortController();
    void api.media
      .listCameras({ robotId }, { signal: controller.signal })
      .then((result) => {
        const list = result.cameras
          .filter((c) => c.descriptor)
          .map((c) => ({
            id: c.descriptor!.cameraId,
            name: c.descriptor!.name || c.descriptor!.cameraId,
          }));
        setCameras(list);
        setCamera(list[0]?.id ?? "");
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(apiError(e));
      });
    return () => controller.abort();
  }, [api, robotId, principal]);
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
        const expires = Number(session.expiresAt?.seconds ?? 0n) * 1000;
        timer = setTimeout(
          () => void connect(),
          Math.max(1000, expires - Date.now() - 30000),
        );
      } catch (e) {
        if (!cancelled) {
          setError(apiError(e));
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
  }, [api, robotId, camera]);
  return (
    <section className="camera-panel backend-camera">
      <div className="panel-title">
        <h3>
          <Camera size={14} />
          {tr("Camera feed")}
        </h3>
        <Badge tone={status === "LIVE" ? "green" : "muted"}>{tr(status)}</Badge>
      </div>
      <select
        aria-label={tr("Select camera")}
        value={camera}
        onChange={(e) => setCamera(e.target.value)}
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
          {tr("No available cameras")}
        </div>
      )}
      {error && <p className="form-error">{error}</p>}
    </section>
  );
}
