// lalala v3: the composer lies over the chat's end. Empty, one compact row: +, the words, the mic and
// a cut-corner send. From the first character a card opens upward over the chat: three lines of words
// over the + (left) and the mic and send (right), which never move, then more a line at a time; empty
// again, it closes back to the row. The chat never moves for it (Tim, 8 Dec: no jumping): the list
// keeps the composer's room at its end, so scrolling down shows the last message whole above it.
// Reading further up, a button jumps to the end, and new
// messages leave the reader where they are. Starts its own lalala (temp state, its own port) and a
// headless, muted Chrome; the brain thread is a fixture (scripts/v3/fixture.mjs).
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

const GEOM = `(() => {
  const list = document.querySelector("[data-v3-list]");
  const box = document.querySelector("[data-v3-composer-box]");
  const plus = document.querySelector("[data-v3-plus]");
  const send = document.querySelector("[data-v3-composer] .v3-send");
  const mic = document.querySelector("[data-v3-mic]");
  const nav = document.querySelector("[data-v3-nav]");
  const field = document.querySelector("[data-v3-composer] textarea");
  // The last thing in the list (a message's time), its own box without the row's spacing.
  const last = [...document.querySelector(".v3-msgs").children].filter((el) => !el.classList.contains("v3-spacer") && el.offsetHeight > 0).at(-1);
  const lastMeta = (last?.querySelector(".v3-meta:last-of-type") ?? last)?.getBoundingClientRect();
  const br = box.getBoundingClientRect();
  const pr = plus.getBoundingClientRect();
  const sr = send.getBoundingClientRect();
  const fr = field.getBoundingClientRect();
  const mr = mic.getBoundingClientRect();
  const inBox = (r) => r.left >= br.left && r.right <= br.right && r.top >= br.top && r.bottom <= br.bottom;
  return {
    atEnd: list.scrollHeight - list.scrollTop - list.clientHeight,
    scrollTop: list.scrollTop,
    listH: list.clientHeight,
    lastTop: lastMeta?.top ?? 0,
    gap: br.top - (lastMeta?.bottom ?? 0),
    boxTop: br.top,
    boxH: br.height,
    boxBottom: br.bottom,
    inBox: inBox(pr) && inBox(mr) && inBox(sr),
    order: pr.right <= mr.left && mr.right <= sr.left && pr.left - br.left <= 12 && br.right - sr.right <= 12,
    oneRow: Math.abs(pr.bottom - sr.bottom) <= 1 && Math.abs(mr.bottom - sr.bottom) <= 1,
    fieldOver: fr.bottom <= sr.top + 1 && fr.left <= pr.right && fr.right >= mr.left,
    fieldBetween: pr.right <= fr.left && fr.right <= mr.left && Math.abs(fr.bottom - sr.bottom) <= 1,
    fieldH: fr.height,
    filled: document.querySelector("[data-v3-composer]").hasAttribute("data-filled"),
    plusLeft: pr.left,
    micLeft: mr.left,
    cut: getComputedStyle(send).borderTopLeftRadius === "0px" && /polygon/.test(getComputedStyle(send).clipPath),
    buttonsTop: sr.top,
    sendBottom: sr.bottom,
    navUnder: !!nav && nav.getBoundingClientRect().top >= br.bottom,
    jump: !!document.querySelector("[data-v3-jump]"),
  };
})()`;

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Network.enable");
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await chrome.page(seedSource({ turns: 40 }));
    await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 10`, "the seeded messages");
    const ev = (body) => chrome.page(`(async () => { const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts"); const s = bridgeState(); ${body} })()`);
    // As in the chat: no card waiting, a message is the last thing.
    await ev(`applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows: s.rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });`);
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); })()`);
    await sleep(600);

    const base = await chrome.page(GEOM);
    check(base.inBox && base.order && base.oneRow && base.cut && base.fieldBetween, "empty: one row, + on the left, the words, then the mic and a cut-corner send");
    check(base.boxH <= 50, `empty: one line high (${base.boxH.toFixed(0)} px)`);
    check(base.navUnder, "the tabs sit under the composer");
    check(base.atEnd <= 2 && base.gap >= 16, `at rest: the last time shows whole above the composer (${base.gap.toFixed(1)} px)`);
    check(!base.jump, "no jump button at the end");
    await chrome.screenshot(NodePath.join(SHOTS, `composer-${size.name}-rest.png`));

    await chrome.page(`document.querySelector("[data-v3-composer] textarea").focus()`);
    // The first character opens the card upward: three lines of words over the fixed row.
    await chrome.cdp("Input.insertText", { text: "h" });
    await sleep(150);
    const first = await chrome.page(GEOM);
    check(first.filled && first.fieldOver && Math.abs(first.fieldH - 80) <= 1, `the first character: the card, three lines (${first.fieldH.toFixed(0)} px) over the buttons`);
    check(Math.abs(first.boxBottom - base.boxBottom) <= 1 && first.boxH > base.boxH, `it opens upward (${base.boxH.toFixed(0)} → ${first.boxH.toFixed(0)} px)`);
    check(Math.abs(first.buttonsTop - base.buttonsTop) <= 0.5 && Math.abs(first.plusLeft - base.plusLeft) <= 0.5 && Math.abs(first.micLeft - base.micLeft) <= 0.5, "the +, mic and send stay where the row had them");
    check(Math.abs(first.lastTop - base.lastTop) <= 0.5 && first.scrollTop === base.scrollTop && first.listH === base.listH, `as it opens, the chat doesn't move (${base.lastTop.toFixed(1)} → ${first.lastTop.toFixed(1)})`);
    await chrome.screenshot(NodePath.join(SHOTS, `composer-${size.name}-typing.png`));
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await sleep(150);
    const closed = await chrome.page(GEOM);
    check(!closed.filled && Math.abs(closed.boxH - base.boxH) <= 1 && closed.fieldBetween, "empty again: back to the one row");
    const steps = [];
    for (let i = 0; i < 8; i += 1) {
      await chrome.cdp("Input.insertText", { text: i === 0 ? "i think the add button on the left does not feel connected to the rest of the textbox." : " also when the textbox gets larger there is a layout shift." });
      await sleep(120);
      steps.push(await chrome.page(GEOM));
    }
    const grown = steps.at(-1);
    check(grown.boxH > base.boxH, `long words: the box grows (${base.boxH.toFixed(0)} → ${grown.boxH.toFixed(0)} px)`);
    check(steps.every((g) => Math.abs(g.boxBottom - base.boxBottom) <= 1), "it grows upward: the box's bottom stays put");
    const jumps = steps.slice(1).map((g, i) => g.boxH - steps[i].boxH);
    check(jumps.every((d) => d >= -1 && d % 22 <= 1.5), `a line (22 px) at a time, no layout jump (${jumps.map((d) => d.toFixed(0)).join(", ")})`);
    check(steps.every((g) => g.order && g.inBox && g.oneRow && g.fieldOver && Math.abs(g.buttonsTop - base.buttonsTop) <= 0.5), "the +, mic and send never move; the words grow over them");
    check(steps.every((g) => Math.abs(g.lastTop - base.lastTop) <= 0.5 && g.scrollTop === base.scrollTop && g.listH === base.listH), `as it grows, the chat never moves (${steps.map((g) => g.lastTop.toFixed(0)).join(", ")})`);
    // What it covers is a scroll away: at the list's end, the last time shows whole above it.
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); })()`);
    await sleep(200);
    const reach = await chrome.page(GEOM);
    check(reach.atEnd <= 2 && reach.gap >= 0, `scrolled to the end, the last time shows whole above the grown composer (${reach.gap.toFixed(1)} px)`);
    await chrome.screenshot(NodePath.join(SHOTS, `composer-${size.name}-grown.png`));

    await sleep(3_000);
    const later = await chrome.page(GEOM);
    check(Math.abs(later.lastTop - reach.lastTop) <= 1, "later on: the chat is still where it was");

    await chrome.page(`(() => { const f = document.querySelector("[data-v3-composer] textarea"); f.select(); })()`);
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await sleep(300);
    const cleared = await chrome.page(GEOM);
    check(Math.abs(cleared.boxH - base.boxH) <= 1 && Math.abs(cleared.lastTop - later.lastTop) <= 0.5, `cleared: the box is as at rest and the chat doesn't drop (${later.lastTop.toFixed(1)} → ${cleared.lastTop.toFixed(1)})`);
    // The room the closed composer left goes on the next scroll: back at the end, the gap is as at rest.
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop -= 400; l.dispatchEvent(new Event("scroll")); })()`);
    await sleep(200);
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); })()`);
    await sleep(300);
    const back = await chrome.page(GEOM);
    check(back.atEnd <= 2 && Math.abs(back.gap - base.gap) <= 1, `scrolled up and back: the gap is as at rest (${back.gap.toFixed(1)} px)`);

    // Reading further up: a jump button; new messages leave the reader where they are.
    await chrome.page(`(() => { const l = document.querySelector("[data-v3-list]"); l.scrollTop = l.scrollHeight - l.clientHeight - 900; l.dispatchEvent(new Event("scroll")); })()`);
    await chrome.until(`!!document.querySelector("[data-v3-jump]")`, "the jump button");
    const before = await chrome.page(`document.querySelector("[data-v3-list]").scrollTop`);
    await ev(`const now = new Date().toISOString(); applyBridgeEvent({ type: "row", row: { visibility: "local", item: { id: "late1", type: "assistant_message", text: "A new reply arrives while you read further up, long enough to take a few lines of the chat column.", streaming: false, parentItemId: null, startedAt: now, updatedAt: now, runId: "rl" } } });`);
    await sleep(500);
    const after = await chrome.page(`document.querySelector("[data-v3-list]").scrollTop`);
    check(Math.abs(after - before) <= 1, `a new message leaves the reader where they are (${before} → ${after})`);
    // Reading further up, the opening composer leaves the reader where they are too.
    const reading = await chrome.page(`document.querySelector("[data-v3-list]").scrollTop`);
    await chrome.page(`document.querySelector("[data-v3-composer] textarea").focus({ preventScroll: true })`);
    await chrome.cdp("Input.insertText", { text: "a\nb\nc\nd" });
    await sleep(300);
    const stillReading = await chrome.page(`document.querySelector("[data-v3-list]").scrollTop`);
    check(Math.abs(stillReading - reading) <= 1, `reading further up, the composer opening moves nothing (${reading} → ${stillReading})`);
    await chrome.page(`(() => { const f = document.querySelector("[data-v3-composer] textarea"); f.select(); })()`);
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await sleep(200);
    const jumpIcon = await chrome.page(`(() => { const b = document.querySelector("[data-v3-jump]"); return b.textContent.trim() === "" && !!b.querySelector("svg") && !!b.getAttribute("aria-label"); })()`);
    check(jumpIcon, "the jump button is icon-only");
    await chrome.screenshot(NodePath.join(SHOTS, `composer-${size.name}-jump.png`));
    await chrome.click("[data-v3-jump]");
    await chrome.until(`(() => { const l = document.querySelector("[data-v3-list]"); return l.scrollHeight - l.scrollTop - l.clientHeight <= 2 && !document.querySelector("[data-v3-jump]"); })()`, "the end");
    check(true, "the jump button takes the reader to the latest and goes");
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
