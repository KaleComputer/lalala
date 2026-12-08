#!/usr/bin/env node
// lalala as T3 Code's own window: builds lalala.talk's static site into .t3-frontend/ for T3 Code
// desktop's View → Use Custom Frontend… (paste this folder's full path, then Trust and Use).
//
// It is the site build as it is, plus a mirror of what the speech workers load from jsDelivr and
// Hugging Face, which T3's window can't (src/voice/browserSpeech/cdn.ts says why and points there).
// Mirrored: the ONNX runtime and parakeet.js, and Parakeet 110M and 0.6B (fp16, the WebGPU build).
// Parakeet 0.6B int8 isn't (picking it in T3's window fails); the voices come with the site itself.
// Downloads are cached in node_modules/.t3-frontend-cache and hard-linked in, so a rebuild fetches
// nothing again and the 1.4 GB sit on disk once.
//
//   npm run t3-frontend   build (again after edits: T3 reloads its window when the build lands)
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, ".t3-frontend");
const cache = path.join(root, "node_modules", ".t3-frontend-cache");
const JSDELIVR = "https://cdn.jsdelivr.net";
const HUGGING_FACE = "https://huggingface.co";
const ORT = "/npm/onnxruntime-web@1.24.1";

/** What the speech workers import (src/voice/browserSpeech/*.worker.ts), plus what those load. */
const FILES = [
  `${ORT}/+esm`,
  `${ORT}/dist/ort.wasm.min.mjs`,
  `${ORT}/dist/ort.bundle.min.mjs`,
  ...["", ".jsep", ".asyncify"].flatMap((variant) => [
    `${ORT}/dist/ort-wasm-simd-threaded${variant}.mjs`,
    `${ORT}/dist/ort-wasm-simd-threaded${variant}.wasm`,
  ]),
  "/npm/parakeet.js@1.4.4/+esm",
];

/** Parakeet's files (src/voice/browserSpeech/parakeet.worker.ts), from Hugging Face to /hf/. */
const HF_FILES = [
  ...["encoder-model.fp16.onnx", "decoder_joint-model.int8.onnx", "vocab.txt"].map(
    (file) => `/ysdede/parakeet-tdt-0.6b-v2-onnx/resolve/main/${file}`,
  ),
  ...["encoder-model.int8.onnx", "decoder_joint-model.int8.onnx", "vocab.txt"].map(
    (file) => `/OpenVoiceOS/nvidia-parakeet-tdt_ctc-110m-onnx/resolve/main/${file}`,
  ),
];

/** jsDelivr's `+esm` modules import others by root path; they are saved as `+esm.mjs` (cdn.ts). */
const local = (file) => file.replace(/\/\+esm$/, "/+esm.mjs");
const ESM_IMPORT = /(["'])(\/npm\/[^"']+?)\1/g;

/** The file in the download cache (fetched once, streamed to disk), its path returned. */
async function cached(host, file) {
  const target = path.join(cache, new URL(host).hostname, file);
  if (fs.existsSync(target)) return target;
  console.log(`t3-frontend: downloading ${host + file}`);
  const response = await fetch(host + file);
  if (!response.ok || !response.body) throw new Error(`${host + file}: ${response.status}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(`${target}.part`));
  fs.renameSync(`${target}.part`, target);
  return target;
}

/** Puts a cached file into the build folder without a second copy on disk. */
function place(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.rmSync(to, { force: true });
  try {
    fs.linkSync(from, to);
  } catch {
    fs.copyFileSync(from, to);
  }
}

async function mirror() {
  const queue = [...FILES];
  const done = new Set();
  while (queue.length > 0) {
    const file = queue.shift();
    if (done.has(file)) continue;
    done.add(file);
    const from = await cached(JSDELIVR, file);
    const target = path.join(out, local(file));
    if (!/\.m?js$|\+esm$/.test(file)) {
      place(from, target);
      continue;
    }
    const text = fs.readFileSync(from, "utf8").replace(ESM_IMPORT, (match, quote, imported) => {
      if (/\.wasm$/.test(imported)) return match;
      queue.push(imported);
      return quote + local(imported) + quote;
    });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  for (const file of HF_FILES) place(await cached(HUGGING_FACE, file), path.join(out, "hf", file));
  console.log(`t3-frontend: mirrored ${done.size + HF_FILES.length} speech files`);
}

const run = (args) =>
  new Promise((resolve, reject) => {
    const child = spawn("npx", ["vite", ...args], { cwd: root, stdio: "inherit" });
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`vite exited ${code}`))));
  });

await run(["build", "--mode", "site", "--outDir", out, "--emptyOutDir"]);
await mirror();
console.log(`t3-frontend: in T3 Code, View → Use Custom Frontend… → ${out}`);
