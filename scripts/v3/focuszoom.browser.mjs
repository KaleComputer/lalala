// lalala v3: the brain's `[focus: card]` zooms to a card on the open canvas, and never switches canvas
// (Tim, 16 Dec: "can u fix the zoom? it just does not zoom. it should also not jump to the canvas
// automatically, only if i ask it to or do it myself, but the card i mentioned should be in the
// viewport then"). A card on another canvas: the open canvas and tab stay, and that canvas opens on
// the card (opened by hand, or before or after its first open), also from a page that never showed
// the canvas yet. `[show: card]` opens its canvas.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome. Desktop and phone.
// Run: node scripts/v3/focuszoom.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
];

// Main: a small card at the start, a tall one far away. Decisions: a tall card far out, like
// Tim's blind voice pick (x 4120, 1000 × 1900), beside a few others.
const CARDS = `import { CanvasCard } from "./CanvasCard";
export default function Cards() {
  return (
    <>
      <CanvasCard id="probe" title="Probe" at={{ x: 12, y: 12, w: 320, h: 200 }}><p>probe</p></CanvasCard>
      <CanvasCard id="far" title="Far away" at={{ x: 6000, y: 4000, w: 1000, h: 1900 }}><p>far</p></CanvasCard>
      <CanvasCard id="d1" canvas="Decisions" title="D one" at={{ x: 12, y: 56, w: 1100, h: 1700 }}><p>d1</p></CanvasCard>
      <CanvasCard id="d2" canvas="Decisions" title="D two" at={{ x: 1128, y: 56, w: 1000, h: 1700 }}><p>d2</p></CanvasCard>
      <CanvasCard id="pick" canvas="Decisions" title="Pick a voice" at={{ x: 4120, y: 56, w: 1000, h: 1900 }}><p>pick</p></CanvasCard>
    </>
  );
}
`;

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

let replies = 0;
/** Adds a finished brain reply to the thread, as T3 would. */
const reply = (text) => {
  const id = `r${(replies += 1)}`;
  return `(async () => {
  const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
  const s = bridgeState();
  const at = new Date().toISOString();
  const rows = s.rows.concat([
    { visibility: "local", item: { id: ${JSON.stringify(id)}, type: "assistant_message", text: ${JSON.stringify(text)}, streaming: false, parentItemId: null, startedAt: at, updatedAt: at, runId: "rz-" + ${JSON.stringify(id)} } },
  ]);
  applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });
})()`;
};

const tab = `document.querySelector("[data-v3]").dataset.tab`;
const openTab = (id) => `document.querySelector('[data-v3-tab="${id}"]').click()`;
const api = `globalThis.__lalalaCanvases`;
const inView = (card) => `!!${api}?.inView?.(${JSON.stringify(card)})`;
const active = `${api}.snapshot().active`;
const store = `import("/src/voice/extras/canvasStore.ts")`;
const lookAway = `${store}.then((m) => { m.setCamera({ x: 0, y: 0, z: 0.05 }); return JSON.stringify(m.getCamera()); })`;
const camera = `${store}.then((m) => JSON.stringify(m.getCamera()))`;
const zoom = `${store}.then((m) => m.getCamera().z)`;

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    await chrome.navigate(`${server.url}?tab=canvas`);
    await chrome.until(`!!${api} && !document.getElementById("lala-boot")`, "the canvas");
    await chrome.page(seedSource({ turns: 2 }));
    // The Decisions canvas, never opened on this device yet.
    const decisions = await chrome.page(`(() => {
      // The shared layout keeps it from an earlier size's run: one Decisions only.
      const had = ${api}.snapshot().list.find((c) => c.name === "Decisions");
      if (had) {
        ${api}.select("main");
        return had.id;
      }
      const before = new Set(${api}.snapshot().list.map((c) => c.id));
      ${api}.create();
      const id = ${api}.snapshot().list.find((c) => !before.has(c.id)).id;
      ${api}.rename(id, "Decisions");
      ${api}.select("main");
      return id;
    })()`);
    await chrome.until(`${active} === "main" && ${inView("probe")}`, "Main with its probe card", 10_000);

    // 1. Same canvas, zoomed far out: the camera pans and zooms onto the far card.
    const away = await chrome.page(lookAway);
    await sleep(300);
    await chrome.page(reply("Here. [focus: far]"));
    await chrome.until(inView("far"), "the far card in view", 5_000).catch(() => {});
    await sleep(600);
    const z = await chrome.page(zoom);
    check((await chrome.page(inView("far"))) && z > 0.2, `same canvas: the camera zooms onto the card (${away} → ${await chrome.page(camera)})`);
    await chrome.screenshot(NodePath.join(SHOTS, `focuszoom-${size.name}-same.png`));

    // 2. A card on Decisions (never opened), from Main: Main and the Canvas tab stay.
    const mainCam = await chrome.page(camera);
    await chrome.page(reply("It's on your Decisions canvas. [focus: pick]"));
    await sleep(1_500);
    check((await chrome.page(active)) === "main", "other canvas: the open canvas stays Main");
    check((await chrome.page(tab)) === "canvas", "other canvas: the tab stays");
    check((await chrome.page(camera)) === mainCam, "other canvas: Main's camera doesn't move");
    // Tim opens Decisions himself: the card is in view.
    await chrome.page(`${api}.select(${JSON.stringify(decisions)})`);
    await chrome.until(inView("pick"), "the pick card in view on Decisions", 10_000).catch(() => {});
    check(await chrome.page(inView("pick")), "other canvas: opening it by hand shows the card (first open)");
    await chrome.screenshot(NodePath.join(SHOTS, `focuszoom-${size.name}-opened.png`));

    // 3. Decisions opened before, looking elsewhere; Main open: the focus aims Decisions now.
    await chrome.page(lookAway);
    await sleep(300);
    await chrome.page(`${api}.select("main")`);
    await chrome.until(`${active} === "main"`, "back on Main");
    await chrome.page(reply("[focus: pick] There."));
    await sleep(800);
    check((await chrome.page(active)) === "main", "aimed again: still on Main");
    await chrome.page(`${api}.select(${JSON.stringify(decisions)})`);
    await sleep(150);
    check(await chrome.page(inView("pick")), "aimed again: Decisions opens on the card at once");
    // And it lasts a reload (the aimed camera is kept on the device).
    await chrome.page(lookAway);
    await sleep(300);
    await chrome.page(`${api}.select("main")`);
    await chrome.page(reply("[focus: pick] There."));
    await sleep(800);
    await chrome.navigate(`${server.url}?tab=canvas`);
    await chrome.until(`!!${api} && !document.getElementById("lala-boot")`, "the canvas after a reload");
    // The brain thread again (the fixture's), so the next replies arrive in it.
    await chrome.page(seedSource({ turns: 2 }));
    await chrome.until(`${active} === "main"`, "Main after the reload", 5_000).catch(() => {});
    await sleep(500);
    await chrome.page(`${api}.select(${JSON.stringify(decisions)})`);
    await chrome.until(inView("pick"), "the pick card in view after the reload", 10_000).catch(() => {});
    check(await chrome.page(inView("pick")), "aimed, then a reload: Decisions still opens on the card");

    // 4. From the chat tab: a focus on another canvas's card leaves the chat open.
    await chrome.page(`${api}.select("main")`);
    await chrome.page(openTab("chat"));
    await chrome.until(`${tab} === "chat"`, "the chat");
    await chrome.page(reply("[focus: pick] It's there."));
    await sleep(1_200);
    check((await chrome.page(tab)) === "chat", "chat tab: a focus on another canvas's card leaves the chat open");

    // 5. `[show: card]` (Tim asked to see it): the Canvas tab, its canvas, the card.
    await chrome.page(reply("[show: pick] Here it is."));
    await chrome.until(`${tab} === "canvas"`, "the canvas tab", 5_000).catch(() => {});
    await chrome.until(`${active} === ${JSON.stringify(decisions)} && ${inView("pick")}`, "Decisions on the card", 10_000).catch(() => {});
    check((await chrome.page(tab)) === "canvas" && (await chrome.page(active)) === decisions && (await chrome.page(inView("pick"))), `[show:] opens the Canvas tab, its canvas and the card (${await chrome.page(tab)}, ${await chrome.page(active)}, ${await chrome.page(camera)})`);
    await chrome.screenshot(NodePath.join(SHOTS, `focuszoom-${size.name}-show.png`));

    // 6. A page that opened on the chat and never showed the canvas (Tim's, 16 Dec): the canvas
    // loads with the focus. A card on Main: the Canvas tab opens and zooms onto it.
    const freshChat = async () => {
      await chrome.page(`localStorage.setItem("lalala:canvas-active", JSON.stringify("main"))`);
      await chrome.navigate(server.url);
      await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "a fresh chat");
      await chrome.page(seedSource({ turns: 2 }));
      check(!(await chrome.page(`!!${api}`)), "fresh page: the canvas hasn't loaded");
    };
    await freshChat();
    await chrome.page(reply("[focus: far] There."));
    await chrome.until(`${tab} === "canvas" && ${inView("far")}`, "the far card from a fresh chat", 15_000).catch(() => {});
    check((await chrome.page(tab)) === "canvas" && (await chrome.page(inView("far"))), "fresh page: a focus on a Main card opens the Canvas tab on it");
    // A card on Decisions: the canvas loads to find it, then the chat comes back and Main stays.
    await freshChat();
    await chrome.page(reply("[focus: pick] It's on Decisions."));
    await sleep(4_000);
    check((await chrome.page(tab)) === "chat", "fresh page: a focus on another canvas's card ends back on the chat");
    await chrome.page(openTab("canvas"));
    await chrome.until(`${tab} === "canvas" && !!${api}`, "the canvas tab");
    check((await chrome.page(active)) === "main", "fresh page: Main is still the open canvas");
    await chrome.page(`${api}.select(${JSON.stringify(decisions)})`);
    await chrome.until(inView("pick"), "the pick card on Decisions", 10_000).catch(() => {});
    check(await chrome.page(inView("pick")), "fresh page: Decisions opens on the card");
  } finally {
    await chrome.close();
  }
}

const server = await startServer(root, { cards: CARDS });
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
