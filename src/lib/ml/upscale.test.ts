import { describe, expect, it } from "vitest";
import { tensorToRgba, tileTensor, tiles, UPSCALE_MODEL } from "./upscale";
import model from "./upscale-model.json";

describe("tiles", () => {
  it("covers every pixel with equal-size tiles that stay inside the image", () => {
    for (const [w, h, t] of [
      [300, 200, 256],
      [512, 512, 256],
      [1000, 37, 256],
      [5, 5, 5],
    ]) {
      const tw = Math.min(t, w);
      const th = Math.min(t, h);
      const covered = new Uint8Array(w * h);
      for (const { x, y } of tiles(w, h, tw, th)) {
        expect(x >= 0 && y >= 0 && x + tw <= w && y + th <= h).toBe(true);
        for (let j = y; j < y + th; j++) for (let i = x; i < x + tw; i++) covered[j * w + i] = 1;
      }
      expect(covered.every(Boolean), `${w}×${h}`).toBe(true);
    }
  });

  it("pulls the last column back instead of adding a sliver", () => {
    expect(tiles(300, 100, 256, 100)).toEqual([
      { x: 0, y: 0 },
      { x: 44, y: 0 },
    ]);
  });
});

describe("tileTensor", () => {
  // 2×1 image: red, blue.
  const rgba = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]);

  it("writes planar RGB in 0..1", () => {
    expect([...tileTensor(rgba, 2, 1, 0, 0, 2, 1)]).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it("repeats the edge pixels outside the image", () => {
    // 4×1 window starting one pixel left of the image: red, red, blue, blue.
    expect([...tileTensor(rgba, 2, 1, -1, 0, 4, 1)]).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  });
});

describe("tensorToRgba", () => {
  it("clamps and rounds, alpha opaque", () => {
    expect([...tensorToRgba(new Float32Array([1.2, 0.5, -0.1, 0.002, 0.25, 1]), 2)]).toEqual([255, 0, 64, 255, 128, 1, 255, 255]);
  });
});

it("the model is a pinned file served from our own origin", () => {
  expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(UPSCALE_MODEL.url).toBe(`/models/${model.file}`);
});
