// lalala v3: the brain's `[focus: <card>]` opens the Canvas tab on that card from whichever tab is
// open (Tim, 9 Dec: on the chat tab a focus did nothing). From the chat, from the agents tab, with
// the canvas already open, and from a full-screen call's tab. A reload with old focus tags in the
// thread stays on the chat.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome. Desktop and phone.
// Run: node scripts/v3/focus.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
];

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

/** Adds a brain reply to the thread (as T3 would), `streaming` or finished. */
const reply = (id, text, { streaming = false, agoMs = 0 } = {}) => `(async () => {
  const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
  const s = bridgeState();
  const at = new Date(Date.now() - ${agoMs}).toISOString();
  const rows = s.rows.filter((r) => r.item.id !== ${JSON.stringify(id)}).concat([
    { visibility: "local", item: { id: ${JSON.stringify(id)}, type: "assistant_message", text: ${JSON.stringify(text)}, streaming: ${streaming}, parentItemId: null, startedAt: at, updatedAt: at, runId: "rf-" + ${JSON.stringify(id)} } },
  ]);
  applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });
})()`;

const tab = `document.querySelector("[data-v3]").dataset.tab`;
const probeInView = `!!globalThis.__lalalaCanvases?.inView?.("probe")`;
const openTab = (id) => `document.querySelector('[data-v3-tab="${id}"]').click()`;
const store = `import("/src/voice/extras/canvasStore.ts")`;
/** Zooms the canvas far out, so a focus has to move the camera to the card. */
const lookAway = `${store}.then((m) => { m.setCamera({ x: 0, y: 0, z: 0.05 }); return JSON.stringify(m.getCamera()); })`;
const camera = `${store}.then((m) => JSON.stringify(m.getCamera()))`;

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await chrome.page(seedSource({ turns: 4 }));
    await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 3`, "the seeded messages");
    // Old replies with focus tags (already in the thread) never move the page.
    await chrome.page(reply("old", "Earlier. [focus: probe]", { agoMs: 5 * 60_000 }));
    await sleep(600);
    check((await chrome.page(tab)) === "chat", "an old focus tag in the thread leaves the chat open");

    // 1. On the chat tab, a new reply's focus tag (still streaming) opens the canvas on the card.
    await chrome.page(reply("f1", "Here it is. [focus: probe] Have", { streaming: true }));
    await chrome.until(`${tab} === "canvas"`, "the canvas tab from the chat", 5_000).catch(() => {});
    check((await chrome.page(tab)) === "canvas", "chat tab: a focus tag opens the Canvas tab");
    await chrome.until(probeInView, "the probe card in view", 10_000).catch(() => {});
    check(await chrome.page(probeInView), "chat tab: and the card is in view");
    await sleep(800);
    check((await chrome.page(tab)) === "canvas" && (await chrome.page(`!!document.querySelector("[data-lalala-canvas-stage]")`)), "chat tab: the canvas stays open");
    await chrome.screenshot(NodePath.join(SHOTS, `focus-${size.name}-from-chat.png`));
    // The same reply growing never focuses again.
    await chrome.page(openTab("chat"));
    await chrome.until(`${tab} === "chat"`, "back on the chat");
    await chrome.page(reply("f1", "Here it is. [focus: probe] Have a look.", { streaming: false }));
    await sleep(600);
    check((await chrome.page(tab)) === "chat", "the same tag again (the reply finishing) leaves the chat open");

    // 2. From the agents tab.
    await chrome.page(openTab("agents"));
    await chrome.until(`${tab} === "agents"`, "the agents tab");
    await chrome.page(reply("f2", "[focus: Probe] There."));
    await chrome.until(`${tab} === "canvas"`, "the canvas tab from agents", 5_000).catch(() => {});
    check((await chrome.page(tab)) === "canvas", "agents tab: a focus tag (by title) opens the Canvas tab");
    await chrome.until(probeInView, "the probe card in view", 10_000).catch(() => {});
    check(await chrome.page(probeInView), "agents tab: and the card is in view");

    // 3. Canvas already open, zoomed far out: the camera moves to the card.
    const away = await chrome.page(lookAway);
    await sleep(300);
    await chrome.page(reply("f3", "Look. [focus: probe#none]"));
    await sleep(1_500);
    const moved = await chrome.page(camera);
    check(moved !== away && (await chrome.page(probeInView)), `canvas tab: the camera moves to the card (${away} → ${moved})`);

    // 4. A full-screen call over the chat: the call goes to its strip and the canvas shows the card.
    await chrome.page(openTab("chat"));
    await chrome.until(`${tab} === "chat"`, "back on the chat");
    await chrome.page(lookAway);
    const stores = `import("/src/voice/v3/stores.ts")`;
    await chrome.page(`${stores}.then((s) => s.setCallView("full"))`);
    await chrome.page(reply("f4", "[focus: probe]"));
    await chrome.until(`${tab} === "canvas"`, "the canvas tab in a call", 5_000).catch(() => {});
    check((await chrome.page(tab)) === "canvas", "a call: a focus tag opens the Canvas tab");
    check((await chrome.page(`${stores}.then((s) => s.currentCallView())`)) === "strip", "a call: the full-screen call goes to its strip");
    await chrome.until(probeInView, "the probe card in view", 10_000).catch(() => {});
    check(await chrome.page(probeInView), "a call: and the card is in view");

    // 5. A reload with all those focus tags in the thread stays on the chat.
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat again");
    // The page's first rows: a reply 20 s old with a focus tag, as a reload right after it gets.
    await chrome.page(reply("f1", "Here it is. [focus: probe] Have a look.", { agoMs: 20_000 }));
    await sleep(800);
    check((await chrome.page(tab)) === "chat", "a reload's history with focus tags leaves the chat open");
  } finally {
    await chrome.close();
  }
}

const server = await startServer(root);
try {
  for (const size of SIZES) await run(server, size);
} finally {
  await server.stop();
}
if (failures.length > 0) {
  console.error(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nok");
