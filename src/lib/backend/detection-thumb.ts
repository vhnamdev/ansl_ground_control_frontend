// GUI review O: robots send no image with detection.found, so grab one real frame from the
// robot's live camera at that moment. It is a camera frame, never a detector crop.
import { useBackend } from "./store";
import { gcsPreferences } from "../gcs-preferences";
import { frameDataUrl } from "../frame-thumb";

const live = new Map<string, Set<HTMLVideoElement>>();
const FIRST_FRAME_MS = 5000;

/** BackendCamera registers its <video> so an open stream can be sampled without a new session. */
export function registerLiveVideo(robotId: string, el: HTMLVideoElement) {
  const set = live.get(robotId) ?? new Set();
  set.add(el);
  live.set(robotId, set);
  return () => void set.delete(el);
}

async function openSessionFrame(robotId: string): Promise<string | undefined> {
  const { api, registry, gcsConfigurations } = useBackend.getState();
  const robot = registry[robotId];
  if (!api || !robot?.capabilities?.cameras.length) return;
  const cams = (await api.media.listCameras({ robotId })).cameras.filter(
    (c) => c.descriptor,
  );
  const preferred = gcsPreferences(
    robot,
    gcsConfigurations[robotId],
  ).preferredCameraId;
  const cameraId = (
    cams.find((c) => c.descriptor!.cameraId === preferred) ?? cams[0]
  )?.descriptor?.cameraId;
  if (!cameraId) return;
  const session = await api.media.openCameraSession({ robotId, cameraId });
  const { Room, RoomEvent, Track, VideoQuality } =
    await import("livekit-client");
  const room = new Room({ adaptiveStream: true, dynacast: true });
  const el = document.createElement("video");
  el.muted = true;
  el.playsInline = true;
  try {
    return await new Promise<string | undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), FIRST_FRAME_MS);
      room.on(RoomEvent.TrackSubscribed, (track, publication, p) => {
        if (p.identity !== session.publisherIdentity) return;
        if (track.kind !== Track.Kind.Video) return;
        publication.setVideoQuality(VideoQuality.LOW);
        track.attach(el);
        void el.play().catch(() => undefined);
        el.addEventListener("loadeddata", () => {
          clearTimeout(timer);
          resolve(frameDataUrl(el));
        });
      });
      room.connect(session.livekitUrl, session.token).catch(() => {
        clearTimeout(timer);
        resolve(undefined);
      });
    });
  } finally {
    el.srcObject = null;
    void room.disconnect();
  }
}

/** One thumbnail for a robot: from an open stream if there is one, else a short low-quality session. */
export async function captureThumb(
  robotId: string,
): Promise<string | undefined> {
  for (const el of live.get(robotId) ?? []) {
    const url = frameDataUrl(el);
    if (url) return url;
  }
  try {
    return await openSessionFrame(robotId);
  } catch {
    return;
  }
}
