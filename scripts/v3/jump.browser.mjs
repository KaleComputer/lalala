// lalala v3: the jump button goes straight to the newest message in one tap, however far up the
// reading is (Tim, 11 Dec: "If I'm clicking to bottom, then I want to jump to the bottom and not wait
// until stuff is loaded."). Far up in a long history with several older pages in, one tap lands at the
// end at once: no smooth crawl through the history, no older page asked for on the way, and it stays
// there.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome; the brain thread is a
// fixture (scripts/v3/fixture.mjs). Run: node scripts/v3/jump.browser.mjs
import * as NodePath from "node:path";

import { pairedHarnessSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
];
const PAGES = 5;
const PAGE_TURNS = 40;

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

const at = `(() => {
  const l = document.querySelector("[data-v3-list]");
  const lr = l.getBoundingClientRect();
  const rows = [...document.querySelectorAll(".v3-row[data-v3-idx]")];
  const last = rows.reduce((a, r) => (Number(r.dataset.v3Idx) > Number(a?.dataset.v3Idx ?? -1) ? r : a), null);
  const lastRect = last?.getBoundingClientRect();
  return {
    below: Math.round(l.scrollHeight - l.clientHeight - l.scrollTop),
    top: Math.round(l.scrollTop),
    lastText: last?.textContent.trim().slice(0, 60) ?? null,
    lastSeen: !!lastRect && lastRect.top < lr.bottom && lastRect.bottom > lr.top,
    jump: !!document.querySelector("[data-v3-jump]"),
    older: globalThis.__older,
  };
})()`;

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { ${pairedHarnessSource()} })();` });
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await chrome.page(`(() => {
      globalThis.__older = 0;
      Object.assign(globalThis.__lalalaAdapters.harness, {
        brain: async () => ({ modelSelection: null, providers: [] }),
        olderHistory: async () => {
          const page = (globalThis.__older += 1);
          const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
          const iso = (ms) => new Date(ms).toISOString();
          const base = Date.now() - 3 * 24 * 60 * 60_000 - page * ${PAGE_TURNS} * 2 * 60_000;
          const rows = [];
          for (let i = 0; i < ${PAGE_TURNS}; i += 1) {
            const at = base + i * 2 * 60_000;
            const id = "p" + page + "-" + i;
            rows.push({ visibility: "local", item: { id: "u" + id, type: "user_message", text: "Older question " + id + " about the long, long history that goes on and on?", streaming: false, parentItemId: null, messageId: "m-" + id, startedAt: iso(at), updatedAt: iso(at), runId: "r" + id, attachments: [] } });
            rows.push({ visibility: "local", item: { id: "a" + id, type: "assistant_message", text: "Older answer " + id + ": a reply long enough to wrap onto a few lines on a phone, so the rows are taller than a guess.", streaming: false, parentItemId: null, startedAt: iso(at + 20_000), updatedAt: iso(at + 25_000), runId: "r" + id } });
          }
          await new Promise((r) => setTimeout(r, 120));
          applyBridgeEvent({ type: "older", rows, older: page < ${PAGES} });
          return true;
        },
      });
    })()`);
    await chrome.page(seedSource({ turns: 60 }));
    const ev = (body) =>
      chrome.page(`(async () => { const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts"); const s = bridgeState(); ${body} })()`);
    await ev(`applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows: s.rows, older: true, context: null, asks: [], agents: [], inbox: { items: [], digestAt: null } });`);
    await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 10`, "the seeded messages");
    await sleep(400);

    // Far up: every older page in, at the very start of the thread.
    for (let i = 0; i < 40 && (await chrome.page(`globalThis.__older`)) < PAGES; i += 1) {
      await chrome.page(`document.querySelector("[data-v3-list]").scrollTop = 0`);
      await sleep(250);
    }
    await chrome.page(`document.querySelector("[data-v3-list]").scrollTop = 0`);
    await sleep(500);
    const far = await chrome.page(at);
    check(far.older === PAGES && far.below > 20_000, `far up in a long history (${far.older} older pages, ${far.below}px below)`);
    await chrome.until(`!!document.querySelector("[data-v3-jump]")`, "the jump button");

    // One tap: at the end within two frames.
    const tapped = await chrome.page(`new Promise((done) => {
      document.querySelector("[data-v3-jump]").click();
      requestAnimationFrame(() => requestAnimationFrame(() => done(${at})));
    })`);
    check(tapped.below <= 2, `one tap lands at the end at once (${tapped.below}px left below)`);
    check(tapped.lastSeen, `the newest message is on screen right away (${tapped.lastText})`);
    check(!tapped.jump, "the jump button goes away");
    await sleep(800);
    const settled = await chrome.page(at);
    check(settled.below <= 2 && settled.lastSeen, `it stays at the end once rows are measured (${settled.below}px below, ${settled.lastText})`);
    check(settled.older === PAGES, `no older page asked for on the way down (${settled.older})`);
    await chrome.screenshot(`${SHOTS}/jump-${size.name}-end.png`);

    // From the middle too, and new words at the end keep it there.
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight / 3; })()`);
    await chrome.until(`!!document.querySelector("[data-v3-jump]")`, "the jump button again");
    await sleep(300);
    const mid = await chrome.page(`new Promise((done) => {
      document.querySelector("[data-v3-jump]").click();
      requestAnimationFrame(() => requestAnimationFrame(() => done(${at})));
    })`);
    check(mid.below <= 2 && mid.lastSeen, `from the middle, one tap to the end (${mid.below}px below)`);
    await ev(`applyBridgeEvent({ type: "row", row: { visibility: "local", item: { id: "late", type: "assistant_message", text: "A new answer right after the jump.", streaming: false, parentItemId: null, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), runId: "late" } } });`);
    await sleep(500);
    const after = await chrome.page(at);
    check(after.below <= 2, `still at the end after more comes in (${after.below}px below, ${after.lastText})`);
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
