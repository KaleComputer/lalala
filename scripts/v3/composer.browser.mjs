// lalala v3: the composer's box holds the + and the send, grows upward with one layout at every
// height, and the list keeps its bottom gap (the last time fully shown above the composer) while it
// grows, shrinks and later on. Starts its own lalala (temp state, its own port) and a headless, muted
// Chrome; the brain thread is a fixture (scripts/v3/fixture.mjs).
// Run: node scripts/v3/composer.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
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

// The gap between the last thing in the list and the composer box, and whether the last time shows whole.
const GEOM = `(() => {
  const list = document.querySelector("[data-v3-list]");
  const box = document.querySelector("[data-v3-composer-box]");
  const plus = document.querySelector("[data-v3-plus]");
  const send = document.querySelector("[data-v3-composer] .v3-send");
  const field = document.querySelector("[data-v3-composer] textarea");
  // The last thing in the list (a message's time, as in the chat), its own box without the row's spacing.
  const last = [...document.querySelector(".v3-msgs").children].filter((el) => !el.classList.contains("v3-spacer")).at(-1);
  const lastMeta = (last?.querySelector(".v3-meta:last-of-type") ?? last)?.getBoundingClientRect();
  const lr = list.getBoundingClientRect();
  const br = box.getBoundingClientRect();
  const pr = plus.getBoundingClientRect();
  const sr = send.getBoundingClientRect();
  const fr = field.getBoundingClientRect();
  return {
    atEnd: list.scrollHeight - list.scrollTop - list.clientHeight,
    metaToList: lr.bottom - (lastMeta?.bottom ?? 0),
    listBottom: lr.bottom,
    boxTop: br.top,
    boxH: br.height,
    boxBottom: br.bottom,
    plusInBox: pr.left >= br.left && pr.right <= br.right && pr.top >= br.top && pr.bottom <= br.bottom,
    plusBottom: pr.bottom,
    sendBottom: sr.bottom,
    fieldBottom: fr.bottom,
    fieldLeft: fr.left,
    plusRight: pr.right,
  };
})()`;

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Network.enable");
    await chrome.cdp("Network.setBlockedURLs", { urls: ["*/__lalala/t3/events*"] });
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await chrome.page(seedSource({ turns: 40 }));
    await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 10`, "the seeded messages");
    // As in the chat: no card waiting, a message is the last thing.
    await chrome.page(`(async () => {
      const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
      const s = bridgeState();
      applyBridgeEvent({ type: "hello", connected: s.connected, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows: s.rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });
    })()`);
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); })()`);
    await sleep(600);

    const base = await chrome.page(GEOM);
    check(base.plusInBox, "the + is inside the composer box");
    check(Math.abs(base.plusBottom - base.sendBottom) <= 1, `the + and send share the bottom line (${base.plusBottom.toFixed(1)} vs ${base.sendBottom.toFixed(1)})`);
    check(base.atEnd <= 2 && base.metaToList >= 16, `at rest: list at its end, last time whole with a gap (${base.metaToList.toFixed(1)} px)`);
    await chrome.screenshot(NodePath.join(SHOTS, `composer-${size.name}-rest.png`));

    await chrome.page(`document.querySelector("[data-v3-composer] textarea").focus()`);
    const steps = [];
    for (let i = 0; i < 6; i += 1) {
      await chrome.cdp("Input.insertText", { text: i === 0 ? "i think the add button on the left does not feel connected to the rest of the textbox." : " also when the textbox gets larger there is a layout shift." });
      await sleep(120);
      steps.push(await chrome.page(GEOM));
    }
    const grown = steps.at(-1);
    check(grown.boxH > base.boxH + 20, `the box grows with the text (${base.boxH.toFixed(0)} → ${grown.boxH.toFixed(0)} px)`);
    check(steps.every((g) => Math.abs(g.boxBottom - base.boxBottom) <= 1), `it grows upward: the box's bottom stays put (${steps.map((g) => g.boxBottom.toFixed(0)).join(", ")})`);
    // Each step grows only by the new lines (22px each), never by a jump in the layout.
    const jumps = steps.map((g, i) => g.boxH - (i === 0 ? base.boxH : steps[i - 1].boxH));
    check(jumps.every((d) => d >= -1 && d % 22 <= 1.5), `grows a line (22 px) at a time, no layout jump (${jumps.map((d) => d.toFixed(0)).join(", ")})`);
    check(steps.every((g) => Math.abs(g.plusBottom - g.sendBottom) <= 1 && g.plusInBox), "the + and send stay on the bottom line inside the box");
    check(steps.every((g) => g.atEnd <= 2 && Math.abs(g.metaToList - base.metaToList) <= 1), `growing: the list stays at its end, last time whole (${steps.map((g) => g.metaToList.toFixed(0)).join(", ")} px)`);
    await chrome.screenshot(NodePath.join(SHOTS, `composer-${size.name}-grown.png`));

    await sleep(4_000);
    const later = await chrome.page(GEOM);
    check(Math.abs(later.metaToList - grown.metaToList) <= 1 && later.atEnd <= 2, `later on: the bottom gap holds (${grown.metaToList.toFixed(1)} → ${later.metaToList.toFixed(1)} px)`);

    await chrome.page(`(() => { const f = document.querySelector("[data-v3-composer] textarea"); f.select(); })()`);
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await sleep(300);
    const cleared = await chrome.page(GEOM);
    check(Math.abs(cleared.boxH - base.boxH) <= 1, `cleared: the box is back to one line (${cleared.boxH.toFixed(0)} px)`);
    check(cleared.atEnd <= 2 && Math.abs(cleared.metaToList - base.metaToList) <= 1, `cleared: the bottom gap is as at rest (${cleared.metaToList.toFixed(1)} px)`);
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
