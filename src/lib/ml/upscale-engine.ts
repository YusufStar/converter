// Image upscaling on the main thread side: feeds the image to the model's worker tile by tile
// and stitches the results onto one canvas.
import { ctx2d, hasTransparency, makeCanvas, type AnyCanvas } from "../image/encode";
import { ortEngine } from "./ort-engine";
import { NET_SCALE, PAD, TILE, UPSCALE_MODEL, tensorToRgba, tileTensor, tiles } from "./upscale";

export const upscaler = ortEngine(UPSCALE_MODEL, "The upscaler stopped (the device may be out of memory)");

/** Upscales `source` (width×height) by `scale` (2 or 4); `onProgress` gets 0..1 as tiles finish. */
export async function upscale(
  source: CanvasImageSource,
  width: number,
  height: number,
  scale: number,
  signal: AbortSignal,
  onProgress: (p: number) => void,
): Promise<AnyCanvas> {
  const src = makeCanvas(width, height);
  ctx2d(src).drawImage(source, 0, 0);
  const data = ctx2d(src).getImageData(0, 0, width, height);
  src.width = src.height = 0;

  const tw = Math.min(TILE, width);
  const th = Math.min(TILE, height);
  const iw = tw + 2 * PAD;
  const ih = th + 2 * PAD;
  const tile = makeCanvas(iw * NET_SCALE, ih * NET_SCALE);
  const tg = ctx2d(tile);
  const out = makeCanvas(width * scale, height * scale);
  const g = ctx2d(out);
  g.imageSmoothingQuality = "high";

  const list = tiles(width, height, tw, th);
  for (const [i, { x, y }] of list.entries()) {
    const input = tileTensor(data.data, width, height, x - PAD, y - PAD, iw, ih);
    const result = await upscaler.run(input, [1, 3, ih, iw], signal);
    tg.putImageData(new ImageData(tensorToRgba(result, tile.width * tile.height), tile.width, tile.height), 0, 0);
    // The tile without its padding; at ×2 the browser halves it with smoothing.
    g.drawImage(tile, PAD * NET_SCALE, PAD * NET_SCALE, tw * NET_SCALE, th * NET_SCALE, x * scale, y * scale, tw * scale, th * scale);
    onProgress((i + 1) / list.length);
  }
  tile.width = tile.height = 0;

  // ponytail: the model is RGB only, so alpha is just scaled smoothly; edges of cut-outs may show a
  // faint dark fringe (transparent pixels are black). Fill them with edge colours first if that matters.
  if (hasTransparency(data)) {
    g.globalCompositeOperation = "destination-in";
    g.drawImage(source, 0, 0, out.width, out.height);
    g.globalCompositeOperation = "source-over";
  }
  return out;
}
