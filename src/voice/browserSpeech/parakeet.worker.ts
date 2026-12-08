// Parakeet TDT (parakeet.js), in the browser on every device: 0.6B v2 with its fp16 encoder on WebGPU
// on desktops, its int8 one on the CPU on phones, whose tab dies setting up fp16 on the GPU (about
// 1.8 GB at once; Tim's iPhone, 14 Nov, three times); or NVIDIA's 110M on the CPU (settings). Files go to
// IndexedDB in pieces and the encoder's weights reach the runtime as external data read from disk a
// slice at a time: buffered whole, the 1.25 GB file ended a phone's tab (13 Nov).
import "./wasmMeter";
import { externalGraph } from "./onnxExternal";
import { trackFiles } from "./readout";
import { downloadFile, dropAllDownloads, isDownloaded, keepDownloads } from "./resumableFetch";
import { cdn } from "./cdn";

const PARAKEET_JS = cdn("https://cdn.jsdelivr.net/npm/parakeet.js@1.4.4/+esm");
const BASE_06B = cdn("https://huggingface.co/ysdede/parakeet-tdt-0.6b-v2-onnx/resolve/main/");
// NVIDIA's stock parakeet-tdt_ctc-110m (CC-BY-4.0), in the same layout parakeet.js loads.
const BASE_110M = cdn("https://huggingface.co/OpenVoiceOS/nvidia-parakeet-tdt_ctc-110m-onnx/resolve/main/");
const DECODER = "decoder_joint-model.int8.onnx";

type Model = {
  transcribe(
    pcm: Float32Array,
    rate: number,
    options: object,
  ): Promise<{
    utterance_text?: string;
    words?: ReadonlyArray<{ text: string; start_time: number; end_time: number }>;
  }>;
};
type ParakeetModule = {
  fromUrls(config: {
    encoderUrl: string;
    encoderDataUrl: Uint8Array;
    decoderUrl: string;
    tokenizerUrl: string;
    filenames: { encoder: string; decoder: string };
    backend: string;
    nMels?: number;
  }): Promise<Model>;
};
type Build = {
  readonly name: string;
  readonly base: string;
  readonly encoder: string;
  readonly expected: number;
  /** On the CPU (WASM provider), else the encoder on WebGPU. */
  readonly cpu: boolean;
  readonly nMels: number;
  /** The prediction network's LSTM layers (parakeet.js assumes the 0.6B's 2). */
  readonly predLayers: number;
};

const WEBGPU: Build = {
  name: "parakeet 0.6b gpu",
  base: BASE_06B,
  encoder: "encoder-model.fp16.onnx",
  expected: 1_248_000_000,
  cpu: false,
  nMels: 128,
  predLayers: 2,
};
const WASM: Build = {
  name: "parakeet 0.6b",
  base: BASE_06B,
  encoder: "encoder-model.int8.onnx",
  expected: 661_000_000,
  cpu: true,
  nMels: 128,
  predLayers: 2,
};
const SMALL: Build = {
  name: "parakeet 110m",
  base: BASE_110M,
  encoder: "encoder-model.int8.onnx",
  expected: 137_000_000,
  cpu: true,
  nMels: 80,
  predLayers: 1,
};
const phone = /iPhone|iPad|iPod|Android/.test(navigator.userAgent);

let model: Promise<Model> | null = null;
let queue: Promise<unknown> = Promise.resolve();

const stage = (name: string, data: Record<string, unknown> = {}) =>
  postMessage({ type: "stage", stage: name, ...data });

async function hasWebGpu() {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  const adapter = (await gpu.requestAdapter().catch(() => null)) as {
    features?: { has(name: string): boolean };
  } | null;
  return adapter?.features?.has("shader-f16") === true;
}

/**
 * The runtime reads mounted external data only through `byteLength` and `subarray` (one tensor at a
 * time, synchronously, in this worker), so this hands it each slice straight from the disk-backed blob.
 */
declare const FileReaderSync: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer };

function blobBytes(blob: Blob): Uint8Array {
  const bytes = new Uint8Array(0);
  Object.defineProperties(bytes, {
    byteLength: { value: blob.size },
    subarray: {
      value: (start = 0, end = blob.size) =>
        new Uint8Array(new FileReaderSync().readAsArrayBuffer(blob.slice(start, end))),
    },
  });
  return bytes;
}

async function loadBuild(parakeet: ParakeetModule, build: Build) {
  const BASE = build.base;
  postMessage({
    type: "load",
    name: build.name,
    expected: build.expected,
    cached: await isDownloaded(BASE + build.encoder),
  });
  // The model's other build would only fill the device's storage (the 0.6B fp16 alone is 1.25 GB).
  await keepDownloads(BASE, [BASE + build.encoder, BASE + DECODER]).catch(() => {});
  // parakeet.js's own cache, from before these downloads.
  indexedDB.deleteDatabase("parakeet-cache-db");
  const progress = trackFiles((loaded, total) => postMessage({ type: "progress", loaded, total }));
  const download = (file: string) =>
    downloadFile(BASE + file, (loaded, total) => progress({ file, loaded, total }));
  const encoder = await download(build.encoder);
  const decoder = await download(DECODER);
  stage("graph");
  const graph = await externalGraph(encoder, `${build.encoder}.data`);
  stage("session", { graphBytes: graph.size });
  const encoderUrl = URL.createObjectURL(graph);
  const decoderUrl = URL.createObjectURL(decoder);
  try {
    const loaded = await parakeet.fromUrls({
      encoderUrl,
      encoderDataUrl: blobBytes(encoder),
      decoderUrl,
      tokenizerUrl: `${BASE}vocab.txt`,
      filenames: { encoder: build.encoder, decoder: DECODER },
      backend: "webgpu-hybrid",
      nMels: build.nMels,
    });
    if (build.predLayers !== 2) await withPredLayers(loaded, build.predLayers);
    stage("warmup");
    // One short pass compiles the GPU shaders, so the first utterance is not the slow one.
    await loaded.transcribe(new Float32Array(16_000), 16_000, {});
    return loaded;
  } finally {
    URL.revokeObjectURL(encoderUrl);
    URL.revokeObjectURL(decoderUrl);
  }
}

// The runtime parakeet.js loads (its bundle imports this exact URL, so this is the same module).
const ORT_ESM = cdn("https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.1/+esm");
const ORT_DIST = cdn("https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.1/dist/");
type Ort = {
  InferenceSession: {
    create(url: string, options?: Record<string, unknown>): Promise<unknown>;
  };
  Tensor: new (type: "float32", data: Float32Array, dims: number[]) => unknown;
  env: { wasm: { wasmPaths?: string } };
};

/** parakeet.js sizes its zero decoder states for 2 layers; the 110M's decoder has 1. */
async function withPredLayers(model: Model, layers: number) {
  const ort = (await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ ORT_ESM)) as Ort;
  const state = model as unknown as {
    predLayers: number;
    predHidden: number;
    _combState1: unknown;
    _combState2: unknown;
  };
  const zeros = new Float32Array(layers * state.predHidden);
  state.predLayers = layers;
  state._combState1 = new ort.Tensor("float32", zeros, [layers, 1, state.predHidden]);
  state._combState2 = new ort.Tensor("float32", zeros.slice(), [layers, 1, state.predHidden]);
}

/**
 * Phones run the int8 encoder on the CPU through the WebGPU build of the runtime: only that build
 * reads the weights mounted slice by slice from disk (the plain WASM one fails with "MountedFiles is
 * not available"), so every session it makes is pinned to the WASM provider here.
 */
async function cpuSessions() {
  const ort = (await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ ORT_ESM)) as Ort;
  const create = ort.InferenceSession.create.bind(ort.InferenceSession);
  ort.InferenceSession.create = (url, options = {}) =>
    create(url, { ...options, executionProviders: ["wasm"] });
}

/** Bytes this origin may still store (a private window gets little); null when the browser won't say. */
async function storageRoom(): Promise<number | null> {
  const estimate = await navigator.storage?.estimate?.().catch(() => null);
  if (!estimate || typeof estimate.quota !== "number") return null;
  return estimate.quota - (estimate.usage ?? 0);
}

const isQuota = (error: unknown) =>
  (error instanceof DOMException && error.name === "QuotaExceededError") ||
  /quota/i.test(String(error));

/** The next smaller build, for a browser without room for this one. */
const smaller = (build: Build): Build | null =>
  build === WEBGPU ? WASM : build === WASM ? SMALL : null;
const byName = (name: unknown) => [WEBGPU, WASM, SMALL].find((build) => build.name === name);

const NO_ROOM =
  "Not enough storage for the voice models in this window. Private windows get little: open lalala.talk in a normal window.";

async function load(choice: unknown, ceiling: unknown) {
  // parakeet.js points the runtime at jsDelivr unless it already has a path: the same one, through
  // cdn.ts (T3 Code's window serves the runtime itself).
  const ort = (await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ ORT_ESM)) as Ort;
  ort.env.wasm.wasmPaths ??= ORT_DIST;
  const parakeet = (await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ PARAKEET_JS)) as ParakeetModule;
  // "auto": phones the 110M, desktops the 0.6B on the GPU where WebGPU has 16-bit floats, else on the CPU.
  const build =
    choice === "110m" ? SMALL
    : choice === "0.6b-cpu" ? WASM
    : choice === "0.6b-gpu" ? WEBGPU
    : phone ? SMALL
    : (await hasWebGpu()) ? WEBGPU
    : WASM;
  // A build that ran out of storage on this page isn't tried again (`ceiling`), and one that can't
  // fit the room left (a private window) steps down before downloading anything: only for Automatic,
  // a model picked in Settings is never swapped for another.
  const picked = choice === "110m" || choice === "0.6b-cpu" || choice === "0.6b-gpu";
  const noRoom = picked && choice !== "110m" ? `${NO_ROOM} Or pick Parakeet 110M in Settings.` : NO_ROOM;
  const step = (from: Build) => (picked ? null : smaller(from));
  const cap = byName(ceiling)?.expected ?? Infinity;
  const room = await storageRoom();
  let fits: Build | null = build;
  while (fits !== null && (fits.expected > cap || (room !== null && room < fits.expected * 1.1)))
    fits = step(fits);
  if (fits === null) throw new Error(noRoom);
  if (fits !== build) stage("storage-fallback", { from: build.name, to: fits.name, room });
  let pick = fits;
  for (;;) {
    if (pick.cpu) await cpuSessions();
    else if (!(await hasWebGpu())) {
      throw new Error(
        "Speech-to-text needs WebGPU with 16-bit floats, and this browser has none. Try Chrome or Safari up to date.",
      );
    }
    try {
      const loaded = await loadBuild(parakeet, pick);
      postMessage({ type: "ready" });
      return loaded;
    } catch (error) {
      if (!isQuota(error)) throw error;
      // Storage ran out mid-download: free everything saved and try the next smaller build.
      await dropAllDownloads().catch(() => {});
      const next = step(pick);
      if (next === null) throw new Error(noRoom);
      stage("storage-fallback", { from: pick.name, to: next.name, quota: true });
      pick = next;
    }
  }
}

self.onmessage = (
  event: MessageEvent<{
    type: string;
    id?: number;
    pcm?: Float32Array;
    model?: string;
    ceiling?: string | null;
  }>,
) => {
  const message = event.data;
  if (model === null) {
    model = load(message.model, message.ceiling);
    model.catch((error: unknown) => postMessage({ type: "failed", message: String(error) }));
  }
  if (message.type !== "transcribe") return;
  queue = queue.then(async () => {
    try {
      // Word times stitch the pieces of a long utterance together (sttPieces.ts).
      const result = await (await model!).transcribe(message.pcm!, 16_000, { returnTimestamps: true });
      const words = (result.words ?? []).map((word) => ({
        text: word.text,
        start: word.start_time,
        end: word.end_time,
      }));
      postMessage({ type: "text", id: message.id, text: (result.utterance_text ?? "").trim(), words });
    } catch (error) {
      postMessage({ type: "error", id: message.id, message: String(error) });
    }
  });
};
