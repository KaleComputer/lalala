// lalala v3: the call button on a phone (Tim, 15 Dec). The tap opens the call view at once as "connecting"
// with no time running (the pill holds the loading animation, Tim 17 Dec: never in the centre); the time starts
// at 00:00 only once the mic is granted and the call runs, and never starts over; a refused mic leaves nothing stuck.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome with a fake microphone whose
// permission the check answers by hand. The call's code is held back 1.5 s so the slow phone shows.
// Run: node scripts/v3/callconnecting.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

// The mic's permission waits for the check: __mic.grant() opens the fake microphone, __mic.deny() refuses.
const micSource = `(() => {
  const md = navigator.mediaDevices;
  const real = md.getUserMedia.bind(md);
  md.getUserMedia = (constraints) => new Promise((resolve, reject) => {
    globalThis.__mic = {
      asked: Date.now(),
      grant: () => real(constraints).then(resolve, reject),
      deny: () => reject(new DOMException("Permission denied", "NotAllowedError")),
    };
  });
})();`;

const SCREEN = `(() => {
  const el = document.querySelector("[data-v3-incall],[data-v3-incall-pre]");
  const call = document.querySelector("[data-v3-call]");
  const time = document.querySelector("[data-v3-call-time]");
  const pre = document.querySelector("[data-v3-incall-pre]");
  return {
    screen: el ? (el.hasAttribute("data-v3-incall-pre") ? "pre" : "engine") : null,
    state: el?.dataset.state ?? null,
    live: call?.hasAttribute("data-live") ?? false,
    time: time?.textContent ?? null,
    connecting: time?.hasAttribute("data-connecting") ?? false,
    loading: !!time?.querySelector("[data-v3-call-loading] i"),
    pillWidth: call ? Math.round(call.getBoundingClientRect().width) : 0,
    // The connecting screen's centre stays empty: nothing drawn in it but the screen itself (Tim, 17 Dec).
    preCentre: pre ? [...pre.querySelectorAll("*")].filter((n) => n.getBoundingClientRect().height > 1 && getComputedStyle(n).visibility !== "hidden" && n.className !== "v3-incall-pre-top").length : 0,
    mic: !!globalThis.__mic,
  };
})()`;
const shape = async (chrome) => JSON.parse(await chrome.page(`JSON.stringify(${SCREEN})`));

async function open(server, { slowCode }) {
  const chrome = await launchChrome({
    args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  });
  await chrome.size(390, 844, true);
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: micSource });
  if (slowCode) {
    await chrome.cdp("Fetch.enable", { patterns: [{ urlPattern: "*CallRuntime.tsx*" }] });
    chrome.on("Fetch.requestPaused", (p) => {
      setTimeout(() => void chrome.cdp("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {}), 1_500);
    });
  }
  await chrome.navigate(server.url);
  await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
  await chrome.page(seedSource({ turns: 2 }));
  return chrome;
}

const server = await startServer(root);
try {
  // ── a tap, a slow phone, the permission still open ──
  console.log("\ntap → connecting → mic granted");
  let chrome = await open(server, { slowCode: true });
  try {
    const before = await shape(chrome);
    check(before.screen === null && !before.live, "the chat before the tap: no call view, the button not live");
    await chrome.click("[data-v3-call]");
    await sleep(250);
    const tapped = await shape(chrome);
    check(tapped.screen === "pre" && tapped.state === "CONNECTING", `the call view is there at once, connecting (${JSON.stringify(tapped)})`);
    check(tapped.live && tapped.connecting && tapped.loading && tapped.time === "", "the pill is live and holds the loading animation, no time yet");
    check(tapped.preCentre === 0, `nothing loads in the centre of the call view (${tapped.preCentre} drawn)`);
    await chrome.screenshot(NodePath.join(SHOTS, "callconnecting-pre.png"));

    // The call's code arrives, the engine starts, the permission prompt is open: still connecting, still no time.
    await chrome.until(`!!globalThis.__mic`, "the mic permission asked", 20_000);
    const seen = [];
    for (let i = 0; i < 8; i += 1) {
      seen.push(await shape(chrome));
      await sleep(500);
    }
    check(seen.every((s) => s.screen !== null && s.state === "CONNECTING"), "the call view stays up, CONNECTING, while the permission is open");
    check(seen.every((s) => s.time === "" && s.connecting && s.loading), "no time runs while the permission is open, the pill loading: " + [...new Set(seen.map((s) => s.time))].join(","));
    check(seen.at(-1).screen === "engine", "the engine's call view took over from the first one");
    await chrome.screenshot(NodePath.join(SHOTS, "callconnecting-engine.png"));

    // The mic is granted: the time starts at 00:00 and only goes forward.
    const grantedAt = Date.now();
    await chrome.page(`globalThis.__mic.grant(); 1`);
    await chrome.until(`/^\\d\\d:\\d\\d$/.test(document.querySelector("[data-v3-call-time]")?.textContent ?? "")`, "the time", 10_000);
    const startedAfter = Date.now() - grantedAt;
    const times = [];
    for (let i = 0; i < 28; i += 1) {
      times.push((await shape(chrome)).time);
      await sleep(250);
    }
    const seconds = times.map((t) => (/^(\d\d):(\d\d)$/.test(t ?? "") ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : -1));
    check(startedAfter < 2_500, `the time starts right after the grant (${startedAfter} ms)`);
    const running = await shape(chrome);
    check(!running.loading && Math.abs(running.pillWidth - seen.at(-1).pillWidth) <= 1, `the pill keeps its width when the time starts (${seen.at(-1).pillWidth} → ${running.pillWidth} px)`);
    check(seconds[0] <= 1, "the first time is 00:00 or 00:01 (" + times[0] + ")");
    check(seconds.every((s, i) => s >= 0 && (i === 0 || s >= seconds[i - 1])), "the time never goes back or resets: " + [...new Set(times)].join(" "));
    check(seconds.at(-1) >= 3, "the time runs on (" + times.at(-1) + ")");
    await chrome.screenshot(NodePath.join(SHOTS, "callconnecting-live.png"));
    await chrome.click("[data-v3-call-end]");
    await sleep(800);
    const ended = await shape(chrome);
    check(ended.screen === null && !ended.live, "End leaves the chat, the button not live");
  } finally {
    await chrome.close();
  }

  // ── a refused mic ──
  console.log("\ntap → mic refused");
  chrome = await open(server, { slowCode: false });
  try {
    await chrome.click("[data-v3-call]");
    await chrome.until(`!!globalThis.__mic`, "the mic permission asked", 20_000);
    const pending = await shape(chrome);
    check(pending.screen !== null && pending.state === "CONNECTING" && pending.loading, "the call view is connecting while the permission is open");
    await chrome.page(`globalThis.__mic.deny(); 1`);
    await sleep(3_000);
    const refused = await shape(chrome);
    check(refused.screen === null && !refused.live && refused.time === null, "a refused mic leaves no call view, no live button, no time (" + JSON.stringify(refused) + ")");
    const calls = JSON.parse((await chrome.page(`localStorage.getItem("lalala:v3:calls")`)) ?? "[]");
    check(calls.length === 1, "and no call is recorded for it (" + calls.length + " calls)");
  } finally {
    await chrome.close();
  }
} finally {
  server.stop();
}
if (failures.length) {
  console.log(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exitCode = 1;
}
