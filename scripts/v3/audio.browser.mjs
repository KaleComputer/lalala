// lalala v3 inline audio players: lazy loading (no fetches or <audio> nodes before play),
// compact cyberpunk HUD rendering on phone and desktop, play/pause, duration, scrubbing,
// and single active playback across players.
// Run: node scripts/v3/audio.browser.mjs
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { forbiddenCss, launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";

/** Generates a valid 16-bit mono PCM WAV tone of `seconds` duration. */
function makeWav(seconds, freqHz, sampleRate = 16_000) {
  const count = Math.floor(seconds * sampleRate);
  const dataBytes = count * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < count; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 6000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

const tempAudioDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-audio-browser-"));
const wavA = NodePath.join(tempAudioDir, "track_a.wav");
const wavB = NodePath.join(tempAudioDir, "track_b.wav");
NodeFS.writeFileSync(wavA, makeWav(2.4, 330));
NodeFS.writeFileSync(wavB, makeWav(3.2, 440));

const badCss = forbiddenCss(root);
check(badCss.length === 0, `no forbidden CSS effects (${badCss.join(", ") || "clean"})`);

const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true, shot: "audio-phone.png" },
  { name: "desktop", width: 1440, height: 900, mobile: false, shot: "audio-desk.png" },
];

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  const audioRequests = [];
  chrome.on("Network.requestWillBeSent", (params) => {
    if (params.request?.url?.includes("/__lalala/audio")) audioRequests.push(params.request.url);
  });
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Network.enable");
    await chrome.cdp("Network.setBlockedURLs", { urls: ["*/__lalala/t3/events*"] });
    await chrome.navigate(server.url);
    await chrome.until(
      `!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`,
      "the chat",
    );

    const seeded = await chrome.page(`(async () => {
      const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
      const now = Date.now();
      const iso = (ms) => new Date(ms).toISOString();
      const wavA = ${JSON.stringify(wavA)};
      const wavB = ${JSON.stringify(wavB)};
      applyBridgeEvent({
        type: "hello",
        connected: true,
        error: null,
        workspaceRoot: "/",
        shell: { id: "audio-test", projectId: "p1", title: "brain", createdAt: iso(now - 60000), runtimeMode: "full-access", interactionMode: "default", active: false },
        rows: [
          {
            visibility: "local",
            item: {
              id: "u1",
              type: "user_message",
              text: "Play the latest voice comparison clips.",
              streaming: false,
              parentItemId: null,
              messageId: "m1",
              startedAt: iso(now - 30000),
              updatedAt: iso(now - 30000),
              runId: "r1",
              attachments: [],
            },
          },
          {
            visibility: "local",
            item: {
              id: "a1",
              type: "assistant_message",
              text: 'Here are the three takes on the same line.\\n[audio src="' + wavA + '" label="Candidate A · Clear take"]\\n[audio src="' + wavB + '" label="Reference B · Baseline"]',
              streaming: false,
              parentItemId: null,
              startedAt: iso(now - 20000),
              updatedAt: iso(now - 20000),
              runId: "r1",
            },
          },
          {
            visibility: "local",
            item: {
              id: "m2",
              type: "user_message",
              text: 'Research clip attached ![Reference C · Compact](' + wavA + ')',
              streaming: false,
              parentItemId: null,
              messageId: "m2",
              startedAt: iso(now - 10000),
              updatedAt: iso(now - 10000),
              runId: "r2",
              trigger: { kind: "message", threadId: "t-res", outcome: null, lead: 'Research clip attached' },
              attachments: [],
            },
          },
        ],
        context: null,
        asks: [],
        agents: [],
        inbox: { items: [], digestAt: null },
      });
      return document.querySelectorAll("[data-v3-audio]").length;
    })()`);

    await chrome.until(`document.querySelectorAll("[data-v3-audio]").length === 3`, "three audio players");
    await sleep(250);

    const idle = await chrome.page(`(() => {
      const players = [...document.querySelectorAll("[data-v3-audio]")];
      const list = document.querySelector("[data-v3-list]");
      return {
        count: players.length,
        audioNodesInDom: document.querySelectorAll("audio").length,
        states: players.map((p) => p.dataset.state),
        labels: players.map((p) => p.querySelector(".v3-audio-label")?.textContent),
        times: players.map((p) => p.querySelector("[data-v3-audio-time]")?.textContent),
        cut: players.every((p) => getComputedStyle(p).clipPath !== "none"),
        aiText: document.querySelector("[data-v3-message='assistant'] p")?.textContent ?? "",
        overflow: list.scrollWidth - list.clientWidth,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    })()`);
    check(idle.count === 3, `rendered 3 inline players (${idle.count}, initial=${seeded})`);
    check(idle.audioNodesInDom === 0, `zero <audio> nodes in DOM before play (${idle.audioNodesInDom})`);
    check(audioRequests.length === 0, `zero /__lalala/audio network requests before play (${audioRequests.length})`);
    check(idle.states.every((s) => s === "idle"), `all players start idle (${idle.states.join(",")})`);
    check(idle.cut, "players use cyberpunk cut frames");
    check(!/\[audio|!\[/.test(idle.aiText), `raw audio tags stripped ("${idle.aiText}")`);
    check(idle.overflow <= 0 && idle.pageOverflow <= 0, `no horizontal overflow (${idle.overflow}/${idle.pageOverflow})`);

    // Play track 1 -> fetches lazily, shows duration, enters playing state.
    await chrome.click("[data-v3-audio]:nth-of-type(1) [data-v3-audio-toggle]");
    await chrome.until(
      `document.querySelector("[data-v3-audio]:nth-of-type(1)")?.dataset.state === "playing"`,
      "track 1 playing",
    );
    await sleep(250);
    const playing1 = await chrome.page(`(() => {
      const p = document.querySelectorAll("[data-v3-audio]");
      return {
        s0: p[0].dataset.state,
        s1: p[1].dataset.state,
        t0: p[0].querySelector("[data-v3-audio-time]").textContent,
        scrubMax: Number(p[0].querySelector("[data-v3-audio-scrub]").max),
      };
    })()`);
    check(audioRequests.length >= 1, `play triggered lazy audio fetch (${audioRequests.length} req)`);
    check(playing1.s0 === "playing" && playing1.s1 === "idle", `track 1 playing, track 2 idle (${playing1.s0}/${playing1.s1})`);
    check(playing1.t0.includes("/ 0:02") && playing1.scrubMax > 2, `real duration loaded (${playing1.t0}, max=${playing1.scrubMax.toFixed(2)})`);

    // Scrub track 1 to 1.2s and confirm time updates.
    await chrome.page(`(() => {
      const input = document.querySelectorAll("[data-v3-audio]")[0].querySelector("[data-v3-audio-scrub]");
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      set.call(input, "1.2");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await sleep(150);
    const scrubbed = await chrome.page(`document.querySelectorAll("[data-v3-audio]")[0].querySelector("[data-v3-audio-time]").textContent`);
    check(scrubbed.startsWith("0:01 /"), `scrubbing seeks track 1 (${scrubbed})`);

    if (size.shot) await chrome.screenshot(NodePath.join(SHOTS, size.shot));

    // Play track 2 -> automatically pauses track 1 (single active playback).
    await chrome.page(`document.querySelectorAll("[data-v3-audio]")[1].querySelector("[data-v3-audio-toggle]").click()`);
    await chrome.until(
      `document.querySelectorAll("[data-v3-audio]")[1]?.dataset.state === "playing"`,
      "track 2 playing",
    );
    const switched = await chrome.page(`(() => {
      const p = document.querySelectorAll("[data-v3-audio]");
      return {
        s0: p[0].dataset.state,
        s1: p[1].dataset.state,
        t1: p[1].querySelector("[data-v3-audio-time]").textContent,
      };
    })()`);
    check(switched.s0 === "paused" && switched.s1 === "playing", `starting track 2 pauses track 1 (${switched.s0}/${switched.s1})`);
    check(switched.t1.includes("/ 0:03"), `track 2 duration loaded (${switched.t1})`);

    // Pause track 2.
    await chrome.page(`document.querySelectorAll("[data-v3-audio]")[1].querySelector("[data-v3-audio-toggle]").click()`);
    await chrome.until(
      `document.querySelectorAll("[data-v3-audio]")[1]?.dataset.state === "paused"`,
      "track 2 paused",
    );
    check(true, "clicking pause stops track 2");
  } finally {
    await chrome.close();
  }
}

NodeFS.mkdirSync(SHOTS, { recursive: true });
const server = await startServer(root);
try {
  for (const size of SIZES) await run(server, size);
} catch (error) {
  failures.push(String(error?.stack ?? error));
  console.error(error);
} finally {
  server.stop();
  NodeFS.rmSync(tempAudioDir, { recursive: true, force: true });
}
if (failures.length > 0) {
  console.error(`\naudio browser check failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`\nok: v3 inline audio players hold on phone and desktop (screenshots in ${SHOTS})`);
