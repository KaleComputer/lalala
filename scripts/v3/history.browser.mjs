// lalala v3: scrolling up loads the thread's older pages with their real messages (Tim, 10 Dec: "when
// i scroll up in the chat, why do i see this and not the chat history?"). A call from before the rows
// held shows only once its page is in, with its real turn count, never as a bare "0 turns" line; the
// reading stays put while the page comes in above it. Reading further up, the jump button and the
// working clock lie on a band in the page's colour, never right on the words ("wtf is this? fix it").
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome; the brain thread is a
// fixture (scripts/v3/fixture.mjs). Run: node scripts/v3/history.browser.mjs
import * as NodePath from "node:path";

import { pairedHarnessSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
];
const DAY = 24 * 60 * 60_000;

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

// Yesterday's call, before every row the page holds at first; its page brings two of its turns.
const beforeLoad = () => `(() => {
  try {
    const now = Date.now();
    localStorage.setItem("lalala:v3:calls", JSON.stringify([{ id: "old", startedAt: now - ${DAY} - 600_000, endedAt: now - ${DAY} }]));
  } catch {}
  ${pairedHarnessSource()}
})();`;

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoad() });
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await chrome.page(`(() => {
      globalThis.__older = 0;
      Object.assign(globalThis.__lalalaAdapters.harness, {
        brain: async () => ({ modelSelection: null, providers: [] }),
        olderHistory: async () => {
          globalThis.__older += 1;
          (globalThis.__olderLog ??= []).push({ top: document.querySelector("[data-v3-list]")?.scrollTop, n: (await import("/src/t3/bridge.ts")).bridgeState().rows.length, older: (await import("/src/t3/bridge.ts")).bridgeState().older });
          const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
          const now = Date.now();
          const iso = (ms) => new Date(ms).toISOString();
          const row = (id, type, text, at, extra = {}) => ({ visibility: "local", item: { id, type, text, streaming: false, parentItemId: null, startedAt: iso(at), updatedAt: iso(at), runId: "r-" + id, attachments: [], ...extra } });
          const start = now - ${DAY} - 600_000;
          const rows = [
            row("o-before", "user_message", "Typed before the call yesterday", start - 3_600_000, { messageId: "m-ob" }),
            row("o-u1", "user_message", "Yesterday in the call, first words", start + 60_000, { messageId: "m-o1" }),
            row("o-a1", "assistant_message", "Yesterday's first answer.", start + 70_000),
            row("o-u2", "user_message", "Yesterday in the call, last words", start + 400_000, { messageId: "m-o2" }),
            row("o-a2", "assistant_message", "Yesterday's last answer.", start + 410_000),
          ];
          await new Promise((r) => setTimeout(r, 150));
          applyBridgeEvent({ type: "older", rows, older: false });
          return true;
        },
      });
    })()`);
    await chrome.page(seedSource({ turns: 24 }));
    const ev = (body) =>
      chrome.page(`(async () => { const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts"); const s = bridgeState(); ${body} })()`);
    // T3 sent only the newest part: there is more before it.
    await ev(`applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows: s.rows, older: true, context: null, asks: [], agents: [], inbox: { items: [], digestAt: null } });`);
    await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 10`, "the seeded messages");
    await sleep(400);

    const callLines = `[...document.querySelectorAll(".v3-row")].map((r) => r.textContent.trim()).filter((t) => /^Call (started|ended)/i.test(t))`;
    const before = await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = 0; return ${callLines}; })()`);
    check(!before.some((t) => /0 turns/.test(t)) && before.length === 0, `no bare call lines before yesterday's page is in (${JSON.stringify(before)})`);

    // At the top now: the page loads. The message at the top of the view stays where it was.
    const anchor = await chrome.page(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const l = document.querySelector("[data-v3-list]").getBoundingClientRect();
      const m = [...document.querySelectorAll("[data-v3-message]")].find((el) => el.getBoundingClientRect().bottom > l.top + 4);
      done({ text: m.textContent.trim().slice(0, 60), top: m.getBoundingClientRect().top });
    })))`);
    await chrome.until(`globalThis.__older > 0`, "the older page asked for");
    await chrome.until(`[...document.querySelectorAll("[data-v3-message]")].some((m) => m.textContent.includes("Yesterday's last answer")) || document.querySelector("[data-v3-list]").scrollTop > 0`, "the older page in");
    await sleep(300);
    const after = await chrome.page(`(() => {
      const m = [...document.querySelectorAll("[data-v3-message]")].find((el) => el.textContent.trim().startsWith(${JSON.stringify(anchor.text)}));
      return m ? m.getBoundingClientRect().top : null;
    })()`);
    check(after !== null && Math.abs(after - anchor.top) < 3, `the reading stays put as the page comes in above (${anchor.top} → ${after})`);

    await chrome.page(`document.querySelector("[data-v3-list]").scrollTop = 0`);
    await sleep(400);
    const lines = await chrome.page(callLines);
    const texts = await chrome.page(`[...document.querySelectorAll("[data-v3-message]")].map((m) => m.textContent.trim())`);
    check(texts.some((t) => t.includes("Yesterday in the call, first words")) && texts.some((t) => t.includes("Typed before the call yesterday")), "yesterday's real messages show");
    check(lines.length === 2 && /2 turns/.test(lines[1]), `yesterday's call shows with its real turns (${JSON.stringify(lines)})`);
    check((await chrome.page(`globalThis.__older`)) === 1, `no more pages asked for once the thread's start is in (${await chrome.page("JSON.stringify(globalThis.__olderLog)")})`);
    await chrome.screenshot(`${SHOTS}/history-${size.name}-top.png`);

    // Reading in the middle: the jump button and the working clock on their band, apart.
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight / 2; })()`);
    await chrome.until(`!!document.querySelector("[data-v3-jump]")`, "the jump button");
    await ev(`applyBridgeEvent({ type: "active", value: true, since: Date.now() - 2_000 });`);
    await chrome.until(`!!document.querySelector("[data-v3-working]")`, "the working clock");
    await sleep(300);
    const band = await chrome.page(`(() => {
      const bottom = document.querySelector(".v3-bottom");
      const style = getComputedStyle(bottom, "::before");
      const b = bottom.getBoundingClientRect();
      const j = document.querySelector("[data-v3-jump]").getBoundingClientRect();
      const w = document.querySelector("[data-v3-working]").getBoundingClientRect();
      const h = parseFloat(style.height);
      const top = b.top + 6 - h;
      // Nothing of the chat shows between the band and the composer.
      const frame = document.querySelector("[data-v3-composer-frame]")?.getBoundingClientRect();
      const sealed = frame ? b.top + 6 >= frame.top - 0.5 : false;
      const apart = w.right <= j.left || w.left >= j.right || w.bottom <= j.top || w.top >= j.bottom;
      return { sealed, content: style.content, h, inBand: j.top >= top + 12 && w.top >= top + 12 && j.bottom <= b.top && w.bottom <= b.top, apart, bg: style.backgroundImage };
    })()`);
    check(band.content !== "none" && band.h >= 60, `a band lies under the jump button (${band.content}, ${band.h}px)`);
    check(band.inBand, "the button and the clock sit on the band's solid part");
    check(band.sealed, "the band reaches down to the composer: no line of the chat shows between");
    check(band.apart, "the clock and the button sit side by side, never on each other");
    await chrome.screenshot(`${SHOTS}/history-${size.name}-jump.png`);
    await ev(`applyBridgeEvent({ type: "active", value: false, since: null });`);
  } finally {
    chrome.close();
  }
}

const server = await startServer(root);
try {
  for (const size of SIZES) await run(server, size);
} finally {
  server.stop();
}
if (failures.length > 0) {
  console.error(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nall ok");
