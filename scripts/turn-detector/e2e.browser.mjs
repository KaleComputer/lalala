// Before/after for the local turn detector in a real lalala page: how long after the last speech each
// turn ends, and how many turns end while the speaker is still mid-turn (a cut-off).
// Starts its own lalala (temp state, its own port, never :5780) and a headless, muted Chrome whose
// fake microphone plays adult speech made with macOS `say` (Samantha, en-US; Daniel, en-GB): 10
// turns, 4 of them with a pause inside (0.7-1.0 s), each followed by 5.5 s of quiet, over -60 dBFS
// noise. Nothing is played aloud. With the computer's shared speech service (5797) the words come
// from it (read only); otherwise from this browser.
//   before: VoiceSession({ turnDetector: false }), the fixed wait (endpointWait / VAD_END).
//   after:  VoiceSession() as shipped: on a capable Mac the page turns smart-turn on by itself.
// Run: bash scripts/turn-detector/e2e.sh   (or node scripts/turn-detector/e2e.browser.mjs)
import { execFileSync } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { launchChrome, sleep, startServer } from "../v3/lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const RATE = 48_000;
const FRAME_MS = 20;
const LEAD_S = 10;
const GAP_S = 5.5;
const SPEECH_DB = -45;
// A pause inside a clip is at most 1 s; clips are 5.5 s apart.
const CLIP_GAP_MS = 2_500;

/** Each clip: its voice and its parts, with the pause (s) before each part after the first. */
const CLIPS = [
  { voice: "Samantha", parts: ["Can you check whether the new build passed all its tests?"] },
  { voice: "Daniel", parts: ["I think we should ship the release tomorrow morning."] },
  { voice: "Samantha", parts: ["So what I want to do is", 0.9, "move the topics card to the left."] },
  { voice: "Daniel", parts: ["Please send the summary to the beta lead."] },
  { voice: "Samantha", parts: ["The thing about the voice is that", 1.0, "it still sounds a little too fast."] },
  { voice: "Daniel", parts: ["What time is the meeting with Karel today?"] },
  { voice: "Samantha", parts: ["Let me think about it.", 0.7, "Okay, go ahead and merge it."] },
  { voice: "Daniel", parts: ["Start a fresh worker and check the logs from last night."] },
  { voice: "Samantha", parts: ["If the tests pass, and the numbers look good,", 0.8, "then we ship it."] },
  { voice: "Daniel", parts: ["Thanks, that's all for now."] },
];

const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-turn-e2e-"));

function readWav(path) {
  const bytes = NodeFS.readFileSync(path);
  const data = bytes.indexOf("data") + 8;
  const out = new Float32Array((bytes.length - data) / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = bytes.readInt16LE(data + i * 2) / 0x8000;
  return out;
}

function speak(voice, text, n) {
  const aiff = NodePath.join(temp, `part-${n}.aiff`);
  const wav = NodePath.join(temp, `part-${n}.wav`);
  execFileSync("say", ["-v", voice, "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", `LEI16@${RATE}`, "-c", "1", aiff, wav]);
  return readWav(wav);
}

/**
 * The fake mic's file: lead-in quiet, then every clip and its gap, as 16-bit mono at 48 kHz. A clip
 * is one `say` call with its pause inside ([[slnc ms]]), so the words before a pause keep the voice's
 * mid-sentence pitch, as a person pausing to think does (a separate call ends each part as a sentence).
 */
function micFile() {
  const pieces = [];
  const silence = (s) => new Float32Array(Math.round(s * RATE));
  pieces.push(silence(LEAD_S));
  let n = 0;
  for (const clip of CLIPS) {
    const text = clip.parts.map((part) => (typeof part === "number" ? `[[slnc ${Math.round(part * 1000)}]]` : part)).join(" ");
    pieces.push(speak(clip.voice, text, n++));
    pieces.push(silence(GAP_S));
  }
  const total = pieces.reduce((sum, p) => sum + p.length, 0);
  const pcm = new Int16Array(total);
  let at = 0;
  let seed = 7;
  const noise = () => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
    return (seed / 0x7fffffff - 0.5) * 2 * 10 ** (-60 / 20) * Math.sqrt(3);
  };
  for (const piece of pieces) {
    for (let i = 0; i < piece.length; i += 1) {
      const v = Math.max(-1, Math.min(1, piece[i] + noise()));
      pcm[at + i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    at += piece.length;
  }
  const wav = Buffer.alloc(44 + pcm.length * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + pcm.length * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcm.length * 2, 40);
  Buffer.from(pcm.buffer).copy(wav, 44);
  const path = NodePath.join(temp, "mic.wav");
  NodeFS.writeFileSync(path, wav);
  return { path, seconds: total / RATE };
}

// Counts every mic frame the session takes (its level) and every turn end at its frame. Patched on
// the instance before start(), so the capture's port calls these.
const HOOK = `(() => {
  const s = window.__s;
  const proto = Object.getPrototypeOf(s);
  window.__levels = [];
  window.__ends = [];
  window.__vadAt = -1;
  s.onFrame = function (pcm, level) {
    window.__levels.push(Math.round(20 * Math.log10(level + 1e-9) * 10) / 10);
    if (window.__vadAt < 0 && this.stt.speechOnly) window.__vadAt = window.__levels.length - 1;
    return proto.onFrame.call(this, pcm, level);
  };
  s.finishUtterance = function () {
    window.__ends.push({
      frame: window.__levels.length - 1,
      kind: "turn",
      closedMs: this.closedMs,
      partial: this.partial,
      prob: this.turnVerdicts ? this.turnVerdicts.lastProb : null,
      finishedAtMs: this.turnVerdicts?.finishedAtMs ?? null,
      detector: this.smartTurn !== null && !this.smartTurnFailed,
    });
    return proto.finishUtterance.call(this);
  };
  s.dropNoiseTurn = function (why) {
    window.__ends.push({ frame: window.__levels.length - 1, kind: "noise", why });
    return proto.dropNoiseTurn.call(this, why);
  };
})()`;

async function runArm(server, mic, arm) {
  const chrome = await launchChrome({
    // --no-sandbox lets the fake capture read its file on macOS; launchChrome adds --mute-audio.
    args: [
      "--no-sandbox",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${mic.path}%noloop`,
      "--autoplay-policy=no-user-gesture-required",
      // Headless Chrome keeps WebGPU off unless asked; desktop Chrome and Safari have it on.
      "--enable-unsafe-webgpu",
    ],
  });
  try {
    await chrome.size(1440, 900, false);
    // Only speech-to-text: no reply voice, so nothing could ever be spoken.
    await chrome.navigate(`${server.url}?speech=stt`);
    await chrome.until(`!document.getElementById("lala-boot")`, "the page", 60_000);
    // Models warm before the mic file starts (it plays from the call's start): the voice detector and
    // speech-to-text, so every clip is heard with both, in both arms.
    await chrome.page(`import("/src/voice/browserSpeech/browser.ts").then(async (b) => {
      b.prewarm();
      const vad = b.openVad(() => {});
      for (let i = 0; i < 600 && !vad.ready(); i += 1) await new Promise((r) => setTimeout(r, 100));
      vad.close();
      for (let i = 0; i < 1200; i += 1) {
        const stt = b.speechStatus("stt");
        if (stt === null || stt.phase === "ready") break;
        await new Promise((r) => setTimeout(r, 100));
      }
    })`);
    const options = arm === "before" ? "{ turnDetector: false }" : "{}";
    await chrome.page(`import("/src/voice/speech.ts").then(({ VoiceSession }) => {
      window.__s = new VoiceSession({ onPhase() {}, onUtterance(t) { (window.__words ??= []).push(t); }, onError(e) { (window.__errors ??= []).push(String(e)); } }, ${options});
      ${HOOK};
      return window.__s.start();
    })`);
    const frames = Math.round((mic.seconds * 1000) / FRAME_MS);
    const deadline = Date.now() + mic.seconds * 1000 + 60_000;
    while (Date.now() < deadline) {
      const n = await chrome.page(`window.__levels.length`);
      if (n >= frames + 50) break;
      await sleep(1_000);
    }
    const result = await chrome.page(`({
      levels: window.__levels,
      ends: window.__ends,
      vadAt: window.__vadAt,
      words: window.__words ?? [],
      errors: window.__errors ?? [],
      detector: window.__s.smartTurn !== null && !window.__s.smartTurnFailed,
    })`);
    await chrome.page(`window.__s.stop()`);
    return result;
  } finally {
    await chrome.close();
  }
}

/** Clips found in the frames the page heard, and each one's turn ends. */
function score(result) {
  const speech = result.levels.map((db) => db > SPEECH_DB);
  const clips = [];
  let last = -Infinity;
  for (let i = 0; i < speech.length; i += 1) {
    if (!speech[i]) continue;
    if ((i - last) * FRAME_MS > CLIP_GAP_MS) clips.push({ start: i, end: i });
    clips[clips.length - 1].end = i;
    last = i;
  }
  const turns = result.ends.filter((e) => e.kind === "turn");
  const rows = clips.map((clip, k) => {
    const next = clips[k + 1]?.start ?? Infinity;
    const inside = turns.filter((e) => e.frame >= clip.start && e.frame <= clip.end);
    const after = turns.find((e) => e.frame > clip.end && e.frame < next);
    return {
      clip: k + 1,
      ready: result.vadAt >= 0 && result.vadAt < clip.start,
      cutOffs: inside.length,
      latencyMs: after ? (after.frame - clip.end) * FRAME_MS : null,
      prob: after?.prob ?? null,
      partial: after?.partial ?? null,
      cut: inside.map((e) => ({ atMs: (e.frame - clip.start) * FRAME_MS, prob: e.prob, partial: e.partial })),
    };
  });
  return rows;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? NaN : s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

const shared = await fetch("http://127.0.0.1:5797/health")
  .then((r) => r.text())
  .then((t) => t.includes('"ready":true'))
  .catch(() => false);
console.log(shared ? "words: the computer's shared speech service (read only)" : "words: this browser");
const mic = micFile();
console.log(`mic: ${CLIPS.length} clips, ${mic.seconds.toFixed(1)} s, macOS say (Samantha, Daniel), -60 dBFS noise`);
const server = await startServer(root, shared ? { env: { LALALA_LOCAL_PORT: "5797" } } : {});
let failed = false;
try {
  const host = await fetch(`${server.url}__lalala/host`).then((r) => r.json());
  console.log(`host: ${host.chip}, ${host.ramGb} GB, same machine ${host.sameMachine}`);
  const arms = {};
  for (const arm of ["before", "after"]) {
    const result = await runArm(server, mic, arm);
    const rows = score(result).filter((r) => r.ready);
    arms[arm] = { rows, result };
    console.log(`\n${arm} (detector ${result.detector ? "on" : "off"}):`);
    for (const r of rows)
      console.log(
        `  clip ${String(r.clip).padStart(2)}  end ${r.latencyMs === null ? "none" : `${r.latencyMs} ms`}  cut-offs ${r.cutOffs}${r.prob === null ? "" : `  p=${r.prob}`}  ${JSON.stringify(r.partial ?? "")}`,
      );
    for (const r of rows) for (const c of r.cut) console.log(`  clip ${r.clip} cut at ${c.atMs} ms p=${c.prob} ${JSON.stringify(c.partial)}`);
    console.log(`  words: ${JSON.stringify(result.words)}`);
    if (result.errors.length) console.log(`  errors: ${result.errors.join("; ")}`);
  }
  const sum = (arm) => {
    const rows = arms[arm].rows;
    const lat = rows.map((r) => r.latencyMs).filter((v) => v !== null);
    return {
      n: rows.length,
      median: median(lat),
      cutOffs: rows.reduce((s, r) => s + r.cutOffs, 0),
      missed: rows.filter((r) => r.latencyMs === null).length,
    };
  };
  const before = sum("before");
  const after = sum("after");
  console.log(
    `\nbefore (fallback): median ${before.median} ms from last speech to turn.end, cut-offs ${before.cutOffs}/${before.n}, no end ${before.missed}`,
  );
  console.log(
    `after (detector):  median ${after.median} ms from last speech to turn.end, cut-offs ${after.cutOffs}/${after.n}, no end ${after.missed}`,
  );
  const checks = [
    [arms.after.result.detector, "the detector was on in the after arm (capability gate passed)"],
    [!arms.before.result.detector, "the detector was off in the before arm"],
    [before.n === CLIPS.length && after.n === CLIPS.length, `all ${CLIPS.length} clips heard in both arms`],
    [after.median < before.median, "after median < before median"],
    [after.cutOffs <= before.cutOffs, "after cut-offs <= before cut-offs"],
  ];
  for (const [ok, what] of checks) {
    console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
    failed ||= !ok;
  }
  NodeFS.writeFileSync(
    NodePath.join(process.env.TURN_E2E_OUT ?? temp, "e2e-result.json"),
    JSON.stringify({ before, after, rows: { before: arms.before.rows, after: arms.after.rows } }, null, 2),
  );
} finally {
  if (process.env.TURN_E2E_OUT) NodeFS.cpSync(NodePath.join(server.temp, "logs"), NodePath.join(process.env.TURN_E2E_OUT, "logs"), { recursive: true });
  server.stop();
  NodeFS.rmSync(temp, { recursive: true, force: true });
}
console.log(failed ? "\nFAIL" : "\nok: no sound played (muted headless Chrome, speech-to-text only)");
process.exit(failed ? 1 : 0);
