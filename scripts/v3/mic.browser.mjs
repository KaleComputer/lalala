// lalala v3: the composer's mic. Tapped, it records and shows it: the + becomes a drop, the mic a red
// stop, and the row between them the recording (a red dot, the time and the mic's own waveform on a
// canvas, about three quarters of the box), while the words so far come into the field. A tap on the
// waveform (or the stop) ends it and the words stay in the field; the drop puts the field back as it
// was. The waveform's animation frame loop runs only while it records.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome with a fake microphone
// playing a spoken sentence (macOS `say`). With the computer's shared speech service running (5797),
// the words are transcribed there (read only, nothing written); without it only the UI is checked.
// Run: node scripts/v3/mic.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import { execFileSync } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true, look: null },
  { name: "desktop", width: 1440, height: 900, mobile: false, look: null },
  { name: "phone-paper", width: 393, height: 852, mobile: true, look: "paper" },
];

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-mic-"));
const mic = NodePath.join(temp, "speech.wav");
execFileSync("say", ["-o", NodePath.join(temp, "speech.aiff"), "Please add a waveform to the chat box while I am recording my voice. Thank you very much."]);
execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@48000", "-c", "1", NodePath.join(temp, "speech.aiff"), mic]);
const shared = await fetch("http://127.0.0.1:5797/health")
  .then((r) => r.text())
  .then((t) => t.includes('"ready"'))
  .catch(() => false);
console.log(shared ? "shared speech service: words are checked" : "no shared speech service: UI only");

const STATE = `(() => {
  const c = document.querySelector("[data-v3-composer]");
  const box = document.querySelector("[data-v3-composer-box]").getBoundingClientRect();
  const rec = document.querySelector("[data-v3-rec]");
  const r = rec?.getBoundingClientRect();
  const canvas = rec?.querySelector("canvas");
  let ink = 0;
  if (canvas) {
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) ink += 1;
  }
  return {
    recording: c.hasAttribute("data-recording"),
    mic: document.querySelector("[data-v3-mic]")?.dataset.state,
    micShown: (() => { const m = document.querySelector("[data-v3-mic]").getBoundingClientRect(); return m.width > 0 && !!document.querySelector("[data-v3-mic] .v3-stop, [data-v3-mic] svg"); })(),
    stop: !!document.querySelector("[data-v3-mic] .v3-stop"),
    cancel: !!document.querySelector("[data-v3-mic-cancel]"),
    share: r ? r.width / box.width : 0,
    time: rec?.querySelector(".v3-rec-time")?.textContent ?? "",
    ink,
    field: document.querySelector("[data-v3-composer] textarea").value,
  };
})()`;

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome({
    // --no-sandbox lets the fake capture read its file on macOS.
    args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${mic}`, "--autoplay-policy=no-user-gesture-required"],
  });
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    await chrome.navigate(size.look ? `${server.url}?look=${size.look}` : server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await chrome.page(seedSource({ turns: 12 }));
    await sleep(500);

    // Counts animation frames the page asks for, to see the loop stop with the recording.
    await chrome.page(`(() => { const raf = window.requestAnimationFrame.bind(window); window.__frames = 0; window.requestAnimationFrame = (cb) => { window.__frames += 1; return raf(cb); }; })()`);
    await chrome.click("[data-v3-mic]");
    await chrome.until(`document.querySelector("[data-v3-composer]").hasAttribute("data-recording")`, "the recording");
    await sleep(2_600);
    const live = await chrome.page(STATE);
    check(live.recording && live.mic === "listening" && live.stop && live.micShown, "recording: the mic stays, as a red stop");
    check(live.cancel, "recording: a drop where the + was");
    check(live.share >= 0.6 && live.share <= 0.9, `recording: the waveform spans about three quarters of the box (${(live.share * 100).toFixed(0)}%)`);
    check(/^0:0[2-3]$/.test(live.time), `recording: the time runs (${live.time})`);
    check(live.ink > 200, `recording: the waveform draws the mic (${live.ink} px inked)`);
    await chrome.screenshot(NodePath.join(SHOTS, `mic-${size.name}-recording.png`));
    if (shared) {
      await chrome.until(`document.querySelector("[data-v3-composer] textarea").value.length > 3`, "the words so far", 8_000).catch(() => {});
      const partial = await chrome.page(STATE);
      check(partial.field.length > 3, `recording: the words so far show in the field ("${partial.field}")`);
      await chrome.screenshot(NodePath.join(SHOTS, `mic-${size.name}-partial.png`));
    }

    // A tap on the waveform ends it: the words stay in the field.
    await chrome.click("[data-v3-rec]");
    await chrome.until(`!document.querySelector("[data-v3-composer]").hasAttribute("data-recording")`, "the end of the recording", 20_000);
    const done = await chrome.page(STATE);
    if (shared) check(/waveform|chat|recording|voice/i.test(done.field), `done: the words are in the field ("${done.field}")`);
    check(done.mic === "off" && !done.cancel, "done: the + and the mic are back");
    const frames = await chrome.page(`window.__frames`);
    await sleep(500);
    check((await chrome.page(`window.__frames`)) - frames <= 2, "done: no animation frames after the recording");
    await chrome.screenshot(NodePath.join(SHOTS, `mic-${size.name}-done.png`));

    // The drop: the field is back as it was.
    const before = await chrome.page(`document.querySelector("[data-v3-composer] textarea").value`);
    await chrome.click("[data-v3-mic]");
    await chrome.until(`document.querySelector("[data-v3-composer]").hasAttribute("data-recording")`, "the second recording");
    await sleep(1_800);
    await chrome.click("[data-v3-mic-cancel]");
    await sleep(300);
    const dropped = await chrome.page(STATE);
    check(!dropped.recording && dropped.field === before, "the drop ends it and leaves the field as it was");
  } finally {
    await chrome.close();
  }
}

const server = await startServer(root, shared ? { env: { LALALA_LOCAL_PORT: "5797" } } : {});
try {
  for (const size of SIZES) await run(server, size);
} finally {
  await server.stop();
  NodeFS.rmSync(temp, { recursive: true, force: true });
}
if (failures.length > 0) {
  console.error(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nok");
