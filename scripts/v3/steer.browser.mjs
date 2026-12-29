// lalala v3: words that wait behind a running turn say "Queued" (never "Sending") and have a hand,
// Steer, that puts exactly that message into the turn (Tim, 29 Dec). On a desktop, a phone and a small
// phone: the hand is a real button by tap and keyboard, 44 px to tap, never over the words, and moves
// nothing; a refused steer says so and can be tried again; the others stay queued in order.
// Starts its own lalala (temp state, its own port, no T3) and a headless, muted Chrome per size.
// Run: node scripts/v3/steer.browser.mjs
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true },
  { name: "small-phone", width: 320, height: 568, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
];
const failures = [];

/** The tab's harness: records what is steered and sent; each steer waits for the check's word. */
const HARNESS = `
  globalThis.__steered = []; globalThis.__sent = []; globalThis.__answer = {};
  globalThis.__testHarness = {
    steer: (id) => { __steered.push(id); return new Promise((ok, no) => { __answer[id] = { ok, no: () => no(new Error("refused")) }; }); },
    send: async (command) => { __sent.push(command.message.messageId); return null; },
    alive: async () => true,
  };`;
const bubble = (text) => `[...document.querySelectorAll("[data-v3-message='user']")].find((m) => m.querySelector(".v3-plate").textContent.includes(${JSON.stringify(text)}))`;
const hand = (id) => `document.querySelector('[data-v3-steer="${id}"]')`;
const label = (text) => `${bubble(text)}?.querySelector("[data-v3-queued]")?.textContent ?? null`;

async function run(server, size) {
  const lines = [];
  const check = (ok, what) => {
    if (!ok) failures.push(`${size.name}: ${what}`);
    lines.push(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  };
  const chrome = await launchChrome();
  const errors = [];
  try {
    const { cdp, page, until } = chrome;
    chrome.on("Runtime.exceptionThrown", ({ exceptionDetails }) => errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text));
    await chrome.size(size.width, size.height, size.mobile);
    await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `${HARNESS}\n${beforeLoadSource()}` });
    await chrome.navigate(server.url);
    await until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await page(seedSource({ turns: 20 }));
    // The bridge's events as the harness sends them: a turn runs, `ids` wait behind it.
    const state = (ids, turn, extraRows = "[]") => page(`(async () => {
      const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
      const s = bridgeState();
      const words = { a: "First, check the small screen", b: "Stop, use the blue one instead of the red one, and tell me when that is in the first version", c: "Then send it to Sarah" };
      const now = Date.now();
      const rows = s.rows.filter((r) => !r.item.streaming).concat(${extraRows});
      applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: { ...s.shell, active: ${turn} !== null }, rows, context: null, asks: [], agents: [], inbox: { items: [], digestAt: null },
        queue: { turn: ${turn}, messages: ${JSON.stringify(ids)}.map((id) => ({ messageId: id, text: words[id] ?? id, at: now, attachments: [] })) } });
    })()`);
    const press = async (id) => {
      const at = await page(`(() => { const r = ${hand(id)}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      if (size.mobile) {
        await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at[0], y: at[1] }] });
        await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 });
      await sleep(150);
    };

    // Queued, first with nothing running (no hand), then behind a turn: the hands move nothing.
    await state(["a", "b", "c"], "null");
    await until(`!!${bubble("Then send it")}`, "the waiting words");
    await sleep(300);
    const tops = `[...document.querySelectorAll("[data-v3-message='user']")].slice(-3).map((m) => Math.round(m.getBoundingClientRect().top * 10) / 10)`;
    const before = await page(tops);
    check((await page(`document.querySelectorAll("[data-v3-steer]").length`)) === 0, "nothing running: no hand");
    await state(["a", "b", "c"], `"t"`);
    await until(`!!${hand("c")}`, "the hands");
    await sleep(300);
    check(JSON.stringify(await page(tops)) === JSON.stringify(before), "the hands move no message");
    const labels = await page(`[...document.querySelectorAll("[data-v3-queued]")].map((l) => l.textContent)`);
    check(labels.join() === "Queued,Queued,Queued", `each waiting bubble says Queued (${labels.join()})`);
    check(!(await page(`document.body.innerText.includes("Sending")`)), "nothing says Sending");
    await chrome.screenshot(NodePath.join(SHOTS, `steer-${size.name}-queued.png`));

    const boxes = await page(`["a", "b", "c"].map((id) => {
      const b = document.querySelector('[data-v3-steer="' + id + '"]'); const m = b.closest("[data-v3-message]"); const r = b.getBoundingClientRect(); const p = m.querySelector(".v3-plate").getBoundingClientRect(); const l = m.querySelector("[data-v3-queued]").getBoundingClientRect(); const dots = m.querySelector("[data-v3-message-actions]").getBoundingClientRect();
      const hit = [[r.left + 3, r.top + 3], [r.right - 3, r.top + 3], [r.left + 3, r.bottom - 3], [r.right - 3, r.bottom - 3]].filter(([x, y]) => y < document.querySelector(".v3-foot").getBoundingClientRect().top).map(([x, y]) => [x, y, document.elementFromPoint(x, y)]).filter(([, , el]) => el?.closest("[data-v3-steer]") !== b).map(([x, y, el]) => [Math.round(x), Math.round(y), el?.className ?? null].join(" "));
      return { tag: b.tagName, w: r.width, h: r.height, over: p.bottom - r.top, right: r.right, left: r.left, label: l.right - r.left, dots: dots.width === 0 ? -1 : dots.right - l.left, hit };
    })`);
    check(boxes.every((b) => b.tag === "BUTTON" && b.w >= 44 && b.h >= 44), `a real button, ${boxes[0].w.toFixed(0)}×${boxes[0].h.toFixed(0)} px to tap`);
    check(boxes.every((b) => b.over <= 0.5 && b.label <= 0.5 && b.dots <= 0.5), `never over the words, the label or the "…" button (${JSON.stringify(boxes[1])})`);
    check(boxes.every((b) => b.hit.length === 0), `all of it can be tapped ${boxes.flatMap((b) => b.hit).join(" · ")}`);
    check(boxes.every((b) => b.left >= 0 && b.right <= size.width) && (await page(`document.documentElement.scrollWidth <= innerWidth && document.querySelector("[data-v3-list]").scrollWidth <= document.querySelector("[data-v3-list]").clientWidth`)), "on the screen, nothing scrolls sideways");
    const { result } = await cdp("Runtime.evaluate", { expression: hand("b") });
    const ax = (await cdp("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false })).nodes[0];
    check(ax.role.value === "button" && ax.name.value === "Steer", `a screen reader hears "${ax.name.value}, ${ax.role.value}"`);

    // A tap: that message only, once.
    await press("b");
    await press("b");
    check((await page(`__steered.join()`)) === "b", `a double tap steers that message once (${await page(`__steered.join()`)})`);
    check((await page(label("the blue one"))) === "Steering" && (await page(label("First, check"))) === "Queued" && (await page(label("Then send"))) === "Queued", "only that bubble says Steering");
    await page(`__answer.b.no()`);
    await sleep(150);
    check((await page(label("the blue one"))) === "Not steered, still queued", "refused: it says so");
    check(await page(`(() => { const r = ${hand("b")}.getBoundingClientRect(); const m = ${hand("b")}.closest(".v3-meta").getBoundingClientRect(); return r.right <= innerWidth && m.left >= 0 && document.documentElement.scrollWidth <= innerWidth; })()`), "and that fits the screen");
    await chrome.screenshot(NodePath.join(SHOTS, `steer-${size.name}-refused.png`));
    await press("b");
    check((await page(`__steered.join()`)) === "b,b", "and the hand works again");
    await page(`__answer.b.ok()`);
    await state(["a", "c"], `"t"`, `[{ visibility: "local", item: { id: "row-b", type: "user_message", text: words.b, streaming: false, parentItemId: null, messageId: "b", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), runId: "t", attachments: [] } }]`);
    await until(`!${hand("b")}`, "the steered message in the turn");
    const order = await page(`[...document.querySelectorAll("[data-v3-message='user']")].slice(-3).map((m) => [m.querySelector("p").textContent.split(" ")[0], m.dataset.pending ?? "in"].join(" "))`);
    check(order.join() === "Stop, in,First, queued,Then queued", `it is in the turn, the others wait in their order (${order.join(" | ")})`);
    await chrome.screenshot(NodePath.join(SHOTS, `steer-${size.name}-steered.png`));

    // By keyboard.
    await page(`${hand("c")}.focus()`);
    check(await page(`document.activeElement === ${hand("c")} && ${hand("c")}.tabIndex === 0`), "the keyboard reaches it");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await sleep(150);
    check((await page(`__steered.join()`)) === "b,b,c" && (await page(`document.activeElement === ${hand("c")}`)), "Enter steers, and the focus stays");
    await page(`__answer.c.no()`);

    // Words typed now: queued with a hand from the start, still there once T3 has them.
    await page(`document.querySelector("[data-v3-composer] textarea").focus()`);
    await cdp("Input.insertText", { text: "typed while it works" });
    await sleep(100);
    await chrome.click("[data-v3-composer] .v3-send");
    await until(`!!${bubble("typed while it works")}?.querySelector("[data-v3-steer]")`, "the typed words with their hand");
    check((await page(label("typed while it works"))) === "Queued", "words just typed say Queued, with the hand");
    await until(`__sent.length === 1`, "the send");
    await sleep(300);
    check((await page(`${bubble("typed while it works")}.querySelector("[data-v3-steer]").dataset.v3Steer === __sent[0]`)), "and the hand names the message that was sent");
    check(errors.length === 0, `no page errors${errors.length > 0 ? ` (${errors.slice(0, 2).join(" | ")})` : ""}`);
  } catch (error) {
    failures.push(`${size.name}: ${error.message}`);
    lines.push(`  FAIL ${error.message}`);
  } finally {
    await chrome.close();
  }
  console.log(`\n${size.name} (${size.width}×${size.height})\n${lines.join("\n")}`);
}

const server = await startServer(root);
try {
  await Promise.all(SIZES.map((size) => run(server, size)));
} finally {
  server.stop();
}
console.log(failures.length === 0 ? "\nall good" : `\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
process.exit(failures.length === 0 ? 0 : 1);
