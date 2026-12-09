// lalala v3 call caption (Tim, 9 Dec: "one, two or three lines move the waveform up and down. The text
// should grow toward the bottom and not influence anything else; the center waveform always stays at the
// same position"). In the call screen, the caption is set to one, two, three and four lines: the wave (the
// room and its canvas) must not move by a pixel, the caption's top must stay put and it grows down, below
// the wave, clear of the End and Mute controls.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome with a fake microphone.
// Run: node scripts/v3/caption.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true },
  { name: "short phone", width: 360, height: 640, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "big screen", width: 2560, height: 1440, mobile: false },
];
const LINES = [
  "Done.",
  "Sure, I can limit the call's width on big screens and send you a few options to look at.",
  "Sure, I can limit the call's width on big screens and send you a few options to look at. The wave stays where it is and this caption only grows downward, one line at a time.",
  "Sure, I can limit the call's width on big screens and send you a few options to look at. The wave stays where it is and this caption only grows downward, one line at a time, however long the sentence I'm saying happens to be, even when it runs on and on.",
];

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

const MEASURE = `(() => {
  const r = (el) => { const b = el?.getBoundingClientRect(); return b ? { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height } : null; };
  const said = document.querySelector("[data-v3-incall] [data-v3-said]");
  const lh = parseFloat(getComputedStyle(said).lineHeight);
  return {
    room: r(document.querySelector("[data-v3-incall] [data-v3-room]")),
    canvas: r(document.querySelector("[data-v3-incall] [data-v3-room] canvas[data-light]")),
    said: r(said),
    lines: Math.round(said.getBoundingClientRect().height / lh),
    ctlTop: Math.min(...[...document.querySelectorAll("[data-v3-incall] .v3-ctl button")].map((b) => b.getBoundingClientRect().top)),
  };
})()`;

const server = await startServer(root);
try {
  for (const size of SIZES) {
    console.log(`\n${size.name} (${size.width}×${size.height})`);
    const chrome = await launchChrome({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
    try {
      await chrome.size(size.width, size.height, size.mobile);
      await chrome.cdp("Network.enable");
      await chrome.cdp("Network.setBlockedURLs", { urls: ["*/__lalala/t3/events*"] });
      await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
      await chrome.navigate(server.url);
      await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
      await chrome.page(seedSource({ turns: 6 }));
      await chrome.click("[data-v3-call]");
      await chrome.until(`!!document.querySelector("[data-v3-incall] [data-v3-room] canvas[data-light]")`, "the call screen");
      await sleep(800);
      const seen = [];
      for (const [i, text] of LINES.entries()) {
        await chrome.page(`(() => { document.querySelector("[data-v3-incall] [data-v3-said]").textContent = ${JSON.stringify(text)}; })()`);
        await sleep(150);
        seen.push(await chrome.page(MEASURE));
        await chrome.screenshot(NodePath.join(SHOTS, `caption-${size.name.replace(" ", "-")}-${i + 1}.png`));
      }
      const [first] = seen;
      const still = seen.every((m) => Math.abs(m.room.top - first.room.top) < 0.5 && Math.abs(m.canvas.top - first.canvas.top) < 0.5);
      check(still, `the wave never moves (room top ${seen.map((m) => m.room.top.toFixed(1)).join(", ")}; canvas top ${seen.map((m) => m.canvas.top.toFixed(1)).join(", ")})`);
      check(seen.every((m) => Math.abs(m.said.top - first.said.top) < 0.5), `the caption's top stays put (${seen.map((m) => m.said.top.toFixed(1)).join(", ")})`);
      const lines = seen.map((m) => m.lines);
      check(lines.slice(0, 3).every((n, i) => i === 0 || n > lines[i - 1]) && lines[0] === 1, `the caption grows down a line at a time (${lines.join(", ")} lines)`);
      check(seen.every((m) => m.said.top >= m.room.bottom - 0.5), `the caption sits below the wave (${first.said.top.toFixed(1)} ≥ ${first.room.bottom.toFixed(1)})`);
      check(seen.every((m) => m.said.bottom <= m.ctlTop + 0.5), `the caption stays clear of End and Mute (${seen.at(-1).said.bottom.toFixed(1)} ≤ ${seen.at(-1).ctlTop.toFixed(1)})`);
      const centre = (first.canvas.top + first.canvas.bottom) / 2;
      const live = await chrome.page(`(() => { const r = document.querySelector("[data-v3-incall] .v3-live").getBoundingClientRect(); return (r.top + r.bottom) / 2; })()`);
      check(Math.abs(centre - live) <= 2, `the wave is the middle of the call area (${centre.toFixed(1)} vs ${live.toFixed(1)})`);
    } finally {
      await chrome.close();
    }
  }
} finally {
  server.stop();
}
console.log(failures.length ? `\n${failures.length} failed` : "\nall passed");
process.exit(failures.length ? 1 : 0);
