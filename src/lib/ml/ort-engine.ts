// One ONNX model in its own worker (see ort.worker.ts), seen from the main thread: download
// and start-up status for the UI, warm-up, idle release, and runs that can be cancelled.
import { createStore, isCached } from "./download";
import type { OrtModel, Reply, Request } from "./ort.worker";

export interface ModelStatus {
  phase: "idle" | "download" | "starting" | "ready" | "error";
  loaded: number;
  total: number;
  /** "WebGPU" or "wasm × N" once ready. */
  backend?: string;
  error?: string;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Call = DistOmit<Request, "id">;

/** `crashMessage` is shown when the worker dies (usually out of memory). */
export function ortEngine(model: OrtModel, crashMessage: string) {
  const status = createStore<ModelStatus>({ phase: "idle", loaded: 0, total: 0 });
  let worker: Worker | null = null;
  let seq = 0;
  const pending = new Map<number, Pending>();
  let loading: Promise<string> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  /** Ends the worker and fails whatever it was doing; the next call starts a fresh one (model from cache). */
  function stop(err: Error) {
    pending.forEach((p) => p.reject(err));
    pending.clear();
    worker?.terminate();
    worker = null;
    loading = null;
  }

  function spawn(): Worker {
    const w = new Worker(new URL("./ort.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.type === "progress") {
        status.set({ phase: data.phase, loaded: data.loaded, total: data.total });
        return;
      }
      const p = pending.get(data.id);
      pending.delete(data.id);
      if (data.type === "error") p?.reject(new Error(data.error));
      else p?.resolve(data.result);
    };
    w.onerror = (e) => {
      e.preventDefault();
      const err = new Error(crashMessage);
      stop(err);
      status.set({ phase: "error", loaded: 0, total: 0, error: err.message });
    };
    return w;
  }

  function call<T>(msg: Call, transfer: Transferable[] = []): Promise<T> {
    clearTimeout(idleTimer);
    worker ??= spawn();
    const id = ++seq;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker!.postMessage({ ...msg, id }, transfer);
    });
  }

  /** Downloads (first time) and starts the model; one shared promise. Resolves to the backend name. */
  function load(): Promise<string> {
    if (loading) return loading;
    status.set({ phase: "starting", loaded: 0, total: model.bytes });
    const p: Promise<string> = call<string>({ type: "load", model }).then(
      (backend) => {
        if (loading === p) status.set({ phase: "ready", loaded: 0, total: 0, backend });
        return backend;
      },
      (e: Error) => {
        if (loading === p) {
          loading = null;
          status.set({ phase: "error", loaded: 0, total: 0, error: e.message });
        }
        throw e;
      },
    );
    loading = p;
    return p;
  }

  const cached = () => isCached(model.url);

  return {
    status,
    load,
    cached,
    /** Warm-up on mount: start the model only if it's already downloaded (no surprise download). */
    async warm() {
      if (!loading && (await cached())) await load().catch(() => {});
    },
    /** Called when the screen unmounts: the worker (and the model's memory) goes after a quiet minute. */
    release() {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (pending.size) return;
        stop(new Error("released"));
        status.set({ phase: "idle", loaded: 0, total: 0 });
      }, 60_000);
    },
    /**
     * Runs the model on one float32 tensor (transferred). Cancelling stops the worker outright
     * (inference can't be interrupted otherwise); the model reloads from cache next time.
     */
    async run(input: Float32Array, dims: number[], signal: AbortSignal): Promise<Float32Array> {
      signal.throwIfAborted();
      const onAbort = () => {
        stop(new DOMException("Cancelled", "AbortError"));
        status.set({ phase: "idle", loaded: 0, total: 0 });
      };
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        await load();
        return await call<Float32Array>({ type: "run", input, dims }, [input.buffer]);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
  };
}
