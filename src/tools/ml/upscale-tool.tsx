import { useEffect, useRef, useState } from "react";
import type { EngineProps } from "../../engines";
import { formatBytes, splitName } from "../../lib/files";
import { useT } from "../../lib/i18n";
import { decodeImage } from "../../lib/image/decode";
import { encodeCanvas } from "../../lib/image/encode";
import { MAX_OUTPUT_PIXELS, UPSCALE_MODEL } from "../../lib/ml/upscale";
import { upscale, upscaler } from "../../lib/ml/upscale-engine";
import { useQueue, type Output } from "../../lib/use-queue";
import { FileInput } from "../../ui/files";
import { Field, Segmented } from "../../ui/kit";
import { Results } from "../../ui/results";
import { RunButton, ToolLayout } from "../../ui/tool-layout";
import { Compare, IMAGE_INPUT, IMAGE_LABEL, ModelLine, beforePreview, bytesOf, useStore } from "./common";
import { s } from "./strings";

type Scale = "2" | "4";
type Format = "png" | "jpg" | "webp";

export default function UpscaleTool({ meta }: EngineProps) {
  const t = useT(s);
  const queue = useQueue();
  const [scale, setScale] = useState<Scale>("4");
  const [format, setFormat] = useState<Format>("png");
  const [cached, setCached] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const status = useStore(upscaler.status);
  const befores = useRef(new WeakMap<Blob, Blob>());
  const n = queue.items.length;

  // The model is small (5 MB), but it still waits for the first click unless it's already cached.
  useEffect(() => {
    let alive = true;
    void upscaler.cached().then((c) => alive && setCached(c));
    void upscaler.warm();
    return () => {
      alive = false;
      upscaler.release();
    };
  }, []);

  const run = () => {
    const k = Number(scale);
    return queue.runEach(async (file, ctx) => {
      const img = await decodeImage(file);
      try {
        const pixels = img.width * img.height * k * k;
        if (pixels > MAX_OUTPUT_PIXELS)
          throw new Error(t("tooLarge", { scale, mp: Math.round(pixels / 1e6), max: MAX_OUTPUT_PIXELS / 1e6 }));
        const canvas = await upscale(img.source, img.width, img.height, k, ctx.signal, (p) => ctx.progress(0.9 * p));
        const blob = await encodeCanvas(canvas, format, { quality: 92, lossless: false, pngColors: 0, icoSizes: [] });
        befores.current.set(blob, await beforePreview(img.source, img.width, img.height));
        const { width, height } = canvas;
        canvas.width = canvas.height = 0;
        return { name: `${splitName(file.name).base}-${scale}x.${format}`, blob, width, height };
      } finally {
        img.close();
      }
    }, 1);
  };

  const current: Output | undefined = queue.outputs.find((o) => o.id === selected) ?? queue.outputs[0];
  const before = current ? befores.current.get(current.blob) : undefined;
  const loading =
    status.phase === "download" ? t("modelDownload", bytesOf(status.loaded, status.total)) : status.phase === "starting" ? t("modelStarting") : null;

  return (
    <ToolLayout
      meta={meta}
      input={<FileInput queue={queue} accept={IMAGE_INPUT} formats={IMAGE_LABEL} />}
      settings={
        <>
          <Field label={t("model")} hint={t("upscaleHint", { size: formatBytes(UPSCALE_MODEL.bytes) })}>
            <ModelLine status={upscaler.status} bytes={UPSCALE_MODEL.bytes} cached={cached} />
          </Field>
          <Field label={t("scale")} hint={t("scaleHint")}>
            <Segmented<Scale>
              label={t("scale")}
              value={scale}
              onChange={setScale}
              size="sm"
              columns={2}
              options={[
                { value: "2", label: "×2" },
                { value: "4", label: "×4" },
              ]}
            />
          </Field>
          <Field label={t("format")}>
            <Segmented<Format>
              label={t("format")}
              value={format}
              onChange={setFormat}
              size="sm"
              columns={3}
              options={[
                { value: "png", label: "PNG" },
                { value: "jpg", label: "JPG" },
                { value: "webp", label: "WebP" },
              ]}
            />
          </Field>
        </>
      }
      action={<RunButton queue={queue} onRun={run} label={n > 1 ? t("upscaleRunN", { n }) : t("upscaleRun")} status={loading} />}
      results={
        <Results outputs={queue.outputs} zipName={`${meta.slug}.zip`}>
          {current && before ? (
            <div className="flex min-w-0 flex-col gap-3">
              <h3 className="text-[13px] font-medium">{t("preview")}</h3>
              {queue.outputs.length > 1 ? (
                <Segmented label={t("preview")} value={current.id} onChange={setSelected} size="sm" options={queue.outputs.map((o) => ({ value: o.id, label: o.name, title: o.name }))} />
              ) : null}
              <Compare before={before} after={current.blob} />
            </div>
          ) : null}
        </Results>
      }
    />
  );
}
