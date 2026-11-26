// Background removal on the main thread side: talks to the ONNX worker, and
// turns the model-sized mask into a full-resolution cut-out with canvas.
import { ctx2d, makeCanvas, type AnyCanvas } from "../image/encode";
import { ortEngine } from "./ort-engine";
import { MODEL, maskToAlpha, refineMask, toTensor, type Refine } from "./rembg";

export type { ModelStatus } from "./ort-engine";

const engine = ortEngine({ url: MODEL.url, bytes: MODEL.bytes, fp16: true }, "The background remover stopped (the device may be out of memory)");

export const modelStatus = engine.status;
export const loadModel = engine.load;
export const modelCached = engine.cached;
/** Warm-up on mount: start the model only if it's already downloaded (no surprise 88 MB download). */
export const warmModel = engine.warm;
export const releaseModel = engine.release;

// Raw masks per input file, so changing edges or background re-renders instantly.
const masks = new WeakMap<File, Uint8ClampedArray>();

/** The model's alpha mask (size×size) for `source`; cancelling stops the model's worker. */
export async function subjectMask(file: File, source: CanvasImageSource, signal: AbortSignal): Promise<Uint8ClampedArray> {
  const hit = masks.get(file);
  if (hit) return hit;
  const m = MODEL;
  const c = makeCanvas(m.size, m.size);
  const g = ctx2d(c);
  g.imageSmoothingQuality = "high";
  // Stretched to the square input, as the model was trained.
  g.drawImage(source, 0, 0, m.size, m.size);
  const tensor = toTensor(g.getImageData(0, 0, m.size, m.size).data, m.size, m.mean, m.std);
  const alpha = maskToAlpha(await engine.run(tensor, [1, 3, m.size, m.size], signal));
  masks.set(file, alpha);
  return alpha;
}

export type Backdrop = { kind: "transparent" } | { kind: "color"; color: string } | { kind: "blur"; amount: number } | { kind: "mask" };

/** Biggest output we draw; past this canvases fail on some browsers (Safari: 16.7 MP). */
const MAX_PIXELS = 36e6;

/** Scales the refined mask up to the photo (smoothly) and applies it as alpha, then adds the backdrop. */
export function composite(
  source: CanvasImageSource,
  width: number,
  height: number,
  alpha: Uint8ClampedArray,
  maskSize: number,
  refine: Refine,
  backdrop: Backdrop,
): AnyCanvas {
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));
  const W = Math.max(1, Math.round(width * k));
  const H = Math.max(1, Math.round(height * k));
  const refined = refineMask(alpha, maskSize, maskSize, refine);

  const white = backdrop.kind === "mask";
  const maskData = new ImageData(maskSize, maskSize);
  for (let i = 0; i < refined.length; i++) {
    const p = i * 4;
    if (white) maskData.data[p] = maskData.data[p + 1] = maskData.data[p + 2] = 255;
    maskData.data[p + 3] = refined[i];
  }
  const small = makeCanvas(maskSize, maskSize);
  ctx2d(small).putImageData(maskData, 0, 0);

  const out = makeCanvas(W, H);
  const g = ctx2d(out);
  g.imageSmoothingQuality = "high";
  if (white) {
    g.fillStyle = "#000";
    g.fillRect(0, 0, W, H);
    g.drawImage(small, 0, 0, W, H);
    return out;
  }
  // Subject: the photo, kept only where the (smoothly upscaled) mask is.
  const subject = makeCanvas(W, H);
  const s = ctx2d(subject);
  s.imageSmoothingQuality = "high";
  s.drawImage(source, 0, 0, W, H);
  s.globalCompositeOperation = "destination-in";
  s.drawImage(small, 0, 0, W, H);
  if (backdrop.kind === "transparent") return subject;
  if (backdrop.kind === "color") {
    g.fillStyle = backdrop.color;
    g.fillRect(0, 0, W, H);
  } else {
    drawBlurred(g, source, W, H, (backdrop.amount * Math.max(W, H)) / 400);
  }
  g.drawImage(subject, 0, 0);
  subject.width = subject.height = 0;
  return out;
}

function drawBlurred(g: CanvasRenderingContext2D, source: CanvasImageSource, W: number, H: number, radius: number) {
  if (typeof g.filter === "string") {
    // Drawn a radius larger on every side so the blur doesn't fade in from transparent edges.
    g.filter = `blur(${radius}px)`;
    g.drawImage(source, -radius, -radius, W + 2 * radius, H + 2 * radius);
    g.filter = "none";
    return;
  }
  // No canvas filters (older Safari): shrink and stretch back, which smooths about as much.
  const f = Math.max(1, radius / 2);
  const tiny = makeCanvas(Math.max(1, Math.round(W / f)), Math.max(1, Math.round(H / f)));
  const t = ctx2d(tiny);
  t.imageSmoothingQuality = "high";
  t.drawImage(source, 0, 0, tiny.width, tiny.height);
  g.drawImage(tiny, 0, 0, W, H);
}
