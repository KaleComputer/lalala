// lalala v3: the Connection card never flashes over the chat (Tim, 16 Dec: "why does lalala flash the 't3
// connect' dialog over and over? just for a split second"). A dev update reloads the tab, and a fresh page has
// no rows and no link until T3's snapshot comes; a dropped socket is the same for a moment. A paired tab keeps
// the chat's place empty for UNLINKED_GRACE_MS before it says T3 is away; an unpaired one asks at once.
// Starts its own lalala (temp state, its own port, T3 unreachable) and a headless, muted Chrome.
// Run: node scripts/v3/unlinked.browser.mjs
import * as NodePath from "node:path";

import { pairedHarnessSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const GRACE_MS = 4000;
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

const CARD = `document.querySelector(".v3-unlinked")?.dataset.v3Unlinked ?? null`;
// Samples the card every 50 ms for `ms`: every value it had (null: no card).
const watch = (chrome, ms) =>
  chrome.page(`new Promise((resolve) => {
    const seen = new Set();
    const end = Date.now() + ${ms};
    const tick = () => {
      seen.add(${CARD});
      if (Date.now() >= end) return resolve([...seen]);
      setTimeout(tick, 50);
    };
    tick();
  })`);

async function open(server, preload) {
  const chrome = await launchChrome();
  await chrome.size(1280, 800, true);
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: preload });
  await chrome.navigate(server.url);
  await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
  return chrome;
}

const server = await startServer(root);
try {
  console.log("\npaired, page load, T3 not answering");
  let chrome = await open(server, pairedHarnessSource());
  try {
    const early = await watch(chrome, GRACE_MS - 1200);
    check(!early.includes("reconnecting") && !early.includes("unpaired"), `no card in the grace (${JSON.stringify(early)})`);
    await sleep(1800);
    check((await chrome.page(CARD)) === "reconnecting", "T3 still away past the grace: the Reaching T3 Code card");

    console.log("\npaired, chat open, the link drops and comes back");
    await chrome.page(seedSource({ turns: 3 }));
    await sleep(200);
    check((await chrome.page(CARD)) === null, "linked with rows: the chat, no card");
    // A fresh harness (a page reload's start, or a brain swap) has no rows and no link until the snapshot.
    await chrome.page(`import("/src/t3/bridge.ts").then(({ applyBridgeEvent }) => applyBridgeEvent({ type: "hello", connected: false, error: "Reconnecting to T3 Code…", shell: null, rows: [] }))`);
    const blip = await watch(chrome, 1500);
    check(!blip.includes("reconnecting"), `no card while it reconnects (${JSON.stringify(blip)})`);
    await chrome.page(seedSource({ turns: 3 }));
    const back = await watch(chrome, GRACE_MS + 500);
    check(back.every((v) => v === null), `back linked: the chat stays, the card never comes (${JSON.stringify(back)})`);
    const rows = await chrome.page(`document.querySelectorAll("[data-v3-message]").length`);
    check(rows > 0, `the chat's messages are on screen (${rows})`);
  } finally {
    await chrome.close();
  }

  console.log("\nnot paired");
  chrome = await open(
    server,
    `(() => {
      let adapters;
      Object.defineProperty(globalThis, "__lalalaAdapters", {
        configurable: true,
        get: () => adapters,
        set(next) { adapters = next; if (next?.harness) next.harness.paired = () => false; },
      });
    })();`,
  );
  try {
    await sleep(300);
    check((await chrome.page(CARD)) === "unpaired", "unpaired: the Connect card at once");
  } finally {
    await chrome.close();
  }
} finally {
  server.stop();
}

if (failures.length > 0) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nall ok");
