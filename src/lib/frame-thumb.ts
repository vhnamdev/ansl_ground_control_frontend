// GUI review O: a playing video frame as a small JPEG data URL.
const MAX_W = 320;

/** Draw the current frame of a playing video as a small JPEG data URL; undefined if no frame yet. */
export function frameDataUrl(
  video: Pick<HTMLVideoElement, "videoWidth" | "videoHeight" | "readyState">,
  makeCanvas: () => HTMLCanvasElement = () => document.createElement("canvas"),
): string | undefined {
  if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return;
  const canvas = makeCanvas();
  const scale = Math.min(1, MAX_W / video.videoWidth);
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  try {
    ctx.drawImage(video as HTMLVideoElement, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.6);
  } catch {
    return; // tainted canvas or encoder failure: keep the placeholder
  }
}
