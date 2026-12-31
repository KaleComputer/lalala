// pipecat's smart-turn v3.2 (BSD-2-Clause, public/models/smart-turn-v3/) in its own worker: given the
// turn's last 8 s of 16 kHz audio, the probability it is finished. Started only on a capable Mac
// (turnDetector.ts); anything failing here leaves the old fixed wait in charge.
// WebGPU with the fp32 model first (~4 ms a verdict on Apple silicon, 15 Dec); without WebGPU, the
// int8 model on WASM (~220-270 ms, still well inside the old wait).
import { capWasmMemory } from "./wasmMeter";
import { SMART_TURN_FRAMES, SMART_TURN_MELS, smartTurnFeatures } from "../whisperFeatures";

capWasmMemory(256); // It uses 89 MB.

const ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.1/dist/ort.webgpu.min.mjs";
const ORT_DIST = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.1/dist/";
const GPU_MODEL = "/models/smart-turn-v3/smart-turn-v3.2-gpu.onnx";
const CPU_MODEL = "/models/smart-turn-v3/smart-turn-v3.2-cpu.onnx";

type Tensor = { readonly data: Float32Array };
type Session = { run(feeds: Record<string, Tensor>): Promise<Record<string, Tensor>> };
type Ort = {
  env: { wasm: { wasmPaths: string; numThreads: number; proxy?: boolean } };
  Tensor: new (type: string, data: unknown, dims: number[]) => Tensor;
  InferenceSession: { create(url: string, options: object): Promise<Session> };
};

let loading: Promise<{ ort: Ort; session: Session; backend: string }> | null = null;

async function load(): Promise<{ ort: Ort; session: Session; backend: string }> {
  const ort = (await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ ORT)) as Ort;
  ort.env.wasm.wasmPaths = ORT_DIST;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 4) : 1;
  ort.env.wasm.proxy = false;
  const open = (path: string, ep: string) =>
    ort.InferenceSession.create(new URL(path, self.location.origin).href, {
      executionProviders: [ep],
      graphOptimizationLevel: "all",
    });
  const empty = () =>
    new ort.Tensor("float32", new Float32Array(SMART_TURN_MELS * SMART_TURN_FRAMES), [1, SMART_TURN_MELS, SMART_TURN_FRAMES]);
  const gpu = (navigator as { gpu?: unknown }).gpu !== undefined;
  if (gpu) {
    try {
      const session = await open(GPU_MODEL, "webgpu");
      // One warm run: the first real verdict is not the slow one (shaders compile here).
      await session.run({ input_features: empty() });
      return { ort, session, backend: "webgpu" };
    } catch {
      // No adapter or a kernel it lacks: WASM below.
    }
  }
  const session = await open(CPU_MODEL, "wasm");
  await session.run({ input_features: empty() });
  return { ort, session, backend: "wasm" };
}

self.onmessage = (event: MessageEvent<{ type: string; spell?: number; checkMs?: number; pcm?: Float32Array }>) => {
  const { type } = event.data;
  if (loading === null) {
    loading = load();
    loading.then(
      ({ backend }) => postMessage({ type: "ready", backend }),
      (error: unknown) => postMessage({ type: "failed", message: String(error) }),
    );
  }
  if (type !== "predict" || event.data.pcm === undefined) return;
  const { spell = 0, checkMs = 0, pcm } = event.data;
  void loading
    .then(async ({ ort, session }) => {
      const t0 = performance.now();
      const features = smartTurnFeatures(pcm);
      const t1 = performance.now();
      const out = await session.run({
        input_features: new ort.Tensor("float32", features, [1, SMART_TURN_MELS, SMART_TURN_FRAMES]),
      });
      const prob = Object.values(out)[0]?.data[0];
      if (typeof prob !== "number" || !Number.isFinite(prob)) throw new Error("no smart-turn probability");
      postMessage({
        type: "verdict",
        spell,
        checkMs,
        prob,
        featureMs: Math.round((t1 - t0) * 10) / 10,
        inferMs: Math.round((performance.now() - t1) * 10) / 10,
        audioMs: Math.round(pcm.length / 16),
      });
    })
    .catch((error: unknown) => postMessage({ type: "failed", message: String(error) }));
};
