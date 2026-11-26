// Image upscaling maths that needs no browser: the model, tiling, pixels ↔ tensors. Unit-tested in Node.
import { bytes as modelBytes, file as modelFile } from "./upscale-model.json";

/**
 * Real-ESRGAN general v3 (SRVGGNetCompact, BSD-3-Clause): the official realesr-general-x4v3 weights
 * exported to ONNX (fp32, dynamic size), 4.9 MB. Upscales 4× and removes blur, noise and JPEG blocks.
 * Served from our own origin: scripts/fetch-assets.mjs places the pinned file (upscale-model.json,
 * SHA-256 checked) in public/models/ before dev and build. Runs on WebGPU or multi-threaded wasm.
 */
export const UPSCALE_MODEL = { url: `/models/${modelFile}`, bytes: modelBytes };

/** The network's own factor; ×2 is the ×4 result drawn at half size, as Real-ESRGAN's --outscale does. */
export const NET_SCALE = 4;
/** Tile side fed to the model, plus real neighbouring pixels on every side so tile seams don't show. */
export const TILE = 256;
export const PAD = 16;
/** Biggest result we draw; past this canvases fail on some browsers. */
export const MAX_OUTPUT_PIXELS = 36e6;

/**
 * Top-left corners of tw×th tiles covering width×height. Every tile has the same size (one tensor
 * shape for the whole image); the last row and column are pulled back inside and overlap their neighbour.
 */
export function tiles(width: number, height: number, tw: number, th: number): { x: number; y: number }[] {
  const starts = (len: number, t: number) => {
    const out: number[] = [];
    for (let p = 0; p < len; p += t) out.push(Math.min(p, len - t));
    return out;
  };
  const xs = starts(width, tw);
  return starts(height, th).flatMap((y) => xs.map((x) => ({ x, y })));
}

/**
 * Planar RGB tensor [1,3,h,w] in 0..1 of the w×h window at (x0, y0) of an RGBA image; outside the
 * image the nearest edge pixel is repeated, so border tiles see no black frame.
 */
export function tileTensor(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, x0: number, y0: number, w: number, h: number): Float32Array {
  const n = w * h;
  const out = new Float32Array(3 * n);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.max(0, y0 + y));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.max(0, x0 + x));
      const p = (sy * width + sx) * 4;
      const i = y * w + x;
      out[i] = rgba[p] / 255;
      out[n + i] = rgba[p + 1] / 255;
      out[2 * n + i] = rgba[p + 2] / 255;
    }
  }
  return out;
}

/** Planar RGB network output (values slightly outside 0..1 happen) → opaque RGBA bytes. */
export function tensorToRgba(out: Float32Array, n: number): Uint8ClampedArray<ArrayBuffer> {
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    // Uint8ClampedArray rounds and clamps on its own.
    rgba[p] = out[i] * 255;
    rgba[p + 1] = out[n + i] * 255;
    rgba[p + 2] = out[2 * n + i] * 255;
    rgba[p + 3] = 255;
  }
  return rgba;
}
