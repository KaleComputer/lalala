// lalala v3: the chat shows the whole voice thread as T3 does: Telegram messages in (marked), what the
// brain sent out with a send command (shown, never spoken), never its silent "..."; a spinner and a clock
// while its turn runs (no words, gone when it ends); pictures whole, at their own size up to the column's width; compact and reset in Settings, reset asking first.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome; the brain thread is a
// fixture (scripts/v3/fixture.mjs). Run: node scripts/v3/thread.browser.mjs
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

async function run(server, size) {
  console.log(`\n${size.name} (${size.width}×${size.height})`);
  const chrome = await launchChrome();
  try {
    await chrome.size(size.width, size.height, size.mobile);
    await chrome.cdp("Network.enable");
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    // The brain as T3 would give it through the tab's harness (this lalala has no T3).
    await chrome.page(`Object.assign(globalThis.__lalalaAdapters.harness, { brain: async () => ({ modelSelection: null, providers: [] }) })`);
    await chrome.page(seedSource({ turns: 20 }));
    await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 10`, "the seeded messages");
    const ev = (body) =>
      chrome.page(`(async () => { const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts"); const s = bridgeState(); ${body} })()`);
    // A Telegram turn: the message in, the brain's send, its silent reply (which shows nothing).
    await ev(`
      const now = Date.now();
      const iso = (ms) => new Date(ms).toISOString();
      const rows = s.rows.filter((r) => !r.item.streaming).concat([
        { visibility: "local", item: { id: "tg1", type: "user_message", text: "[telegram] are the builds green?", streaming: false, parentItemId: null, messageId: "m-tg1", startedAt: iso(now - 30_000), updatedAt: iso(now - 30_000), runId: "rt", attachments: [] } },
        { visibility: "local", item: { id: "cmd1", type: "command_execution", text: "", streaming: false, parentItemId: null, startedAt: iso(now - 28_000), updatedAt: iso(now - 28_000), runId: "rt", sent: { text: "Yes, all green.", file: false } } },
        { visibility: "local", item: { id: "sil1", type: "assistant_message", text: "...", streaming: false, parentItemId: null, startedAt: iso(now - 27_000), updatedAt: iso(now - 27_000), runId: "rt" } },
      ]);
      applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });
    `);
    await chrome.until(`!!document.querySelector("[data-v3-message='sent']")`, "the Telegram turn");
    const turn = await chrome.page(`(() => {
      const msgs = [...document.querySelectorAll("[data-v3-message]")].slice(-2);
      return {
        kinds: msgs.map((m) => m.dataset.v3Message),
        tgText: msgs[0]?.querySelector("p")?.textContent ?? "",
        tgVia: !!msgs[0]?.querySelector(".v3-via[aria-label='From Telegram'] svg"),
        sentText: msgs[1]?.querySelector("p")?.textContent ?? "",
        sentVia: !!msgs[1]?.querySelector(".v3-via[aria-label='Sent to Telegram'] svg"),
        silentRow: [...document.querySelectorAll(".v3-row")].some((r) => /^[\s.…]*\d\d:\d\d$/.test(r.textContent.trim())),
      };
    })()`);
    check(JSON.stringify(turn.kinds) === JSON.stringify(["user", "sent"]), `a Telegram turn in order: in, then sent (${turn.kinds.join(", ")})`);
    check(turn.tgText === "are the builds green?" && turn.tgVia, `Telegram message without its tag, with a send icon (${turn.tgText})`);
    check(turn.sentText === "Yes, all green." && turn.sentVia, `what the brain sent shows with a send icon (${turn.sentText})`);
    check(!turn.silentRow, "a silent \"...\" turn shows no row and no time");

    // The message menu: right click on a message (its own button on touch): Reply, Copy.
    const sentAt = await chrome.page(`(() => { const p = document.querySelector("[data-v3-message='sent'] ${size.mobile ? "[data-v3-message-actions]" : "p"}").getBoundingClientRect(); return { x: Math.round(p.left + 20), y: Math.round(p.top + p.height / 2) }; })()`);
    const openMenu = async () => {
      if (size.mobile) {
        await chrome.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: sentAt.x, y: sentAt.y }] });
        await sleep(60);
        await chrome.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else {
        await chrome.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: sentAt.x, y: sentAt.y, button: "right", clickCount: 1 });
        await chrome.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: sentAt.x, y: sentAt.y, button: "right", clickCount: 1 });
      }
    };
    await openMenu();
    await chrome.until(`!!document.querySelector("[data-v3-message-menu]")`, size.mobile ? "the menu on a tap on its button" : "the menu on a right click");
    const items = await chrome.page(`[...document.querySelectorAll("[data-v3-message-menu] [role=menuitem]")].map((b) => b.dataset.v3MenuItem)`);
    check(JSON.stringify(items) === JSON.stringify(["reply", "copy"]), `${size.mobile ? "a tap on its button" : "a right click on a message"} opens the message menu: ${items.join(", ")}`);
    await chrome.screenshot(NodePath.join(SHOTS, `menu-${size.name}.png`));
    // (Taking a screenshot can resize the page, which closes the menu.)
    if (!(await chrome.page(`!!document.querySelector("[data-v3-message-menu]")`))) await openMenu();
    await chrome.until(`!!document.querySelector("[data-v3-menu-item='reply']")`, "the menu again");
    await chrome.page(`document.querySelector("[data-v3-menu-item='reply']").click()`);
    await chrome.until(`!document.querySelector("[data-v3-message-menu]") && !!document.querySelector("[data-v3-reply]")`, "the reply over the composer");
    const replying = await chrome.page(`({ text: document.querySelector("[data-v3-reply]").textContent, focused: document.activeElement === document.querySelector("[data-v3-composer] textarea") })`);
    check(/lalala\s*Yes, all green\./.test(replying.text) && replying.focused, `Reply: the message as a quote over the composer, cursor in the field (${replying.text})`);
    await chrome.cdp("Input.insertText", { text: "great, ship it" });
    await chrome.page(`document.querySelector("[data-v3-composer] .v3-send").click()`);
    await chrome.until(`[...document.querySelectorAll("[data-v3-quote]")].some((q) => q.textContent.includes("lalala: Yes, all green."))`, "the reply in the chat");
    const sentReply = await chrome.page(`(() => { const q = [...document.querySelectorAll("[data-v3-quote]")].at(-1); return { quote: q.textContent, words: q.parentElement.querySelector("p")?.textContent ?? "", chip: !!document.querySelector("[data-v3-reply]") }; })()`);
    check(sentReply.words === "great, ship it" && !sentReply.chip, `the reply goes with its quote, shown above the words (${sentReply.quote} | ${sentReply.words})`);

    // Pictures whole: a wide screenshot at its own shape, uncropped, as wide as the column (it is wider).
    await ev(`
      const now = Date.now();
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#335"/><rect x="0" y="0" width="80" height="900" fill="#e8553e"/><rect x="1520" y="0" width="80" height="900" fill="#e8553e"/></svg>';
      const url = "data:image/svg+xml," + encodeURIComponent(svg);
      const rows = s.rows.concat([{ visibility: "local", item: { id: "shot1", type: "user_message", text: "see screenshot", streaming: false, parentItemId: null, messageId: "m-shot1", startedAt: new Date(now - 10_000).toISOString(), updatedAt: new Date(now - 10_000).toISOString(), runId: "rs1", attachments: [{ id: "shot1", type: "image", name: "shot.png", mimeType: "image/png", sizeBytes: 5000, url }] } }]);
      applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });
    `);
    await chrome.until(`(() => { const t = [...document.querySelectorAll("[data-v3-thumb]")].at(-1); const r = t?.getBoundingClientRect(); return !!r && Math.abs(r.width / r.height - 16 / 9) < 0.03; })()`, "the screenshot at its own shape");
    const pic = await chrome.page(`(() => {
      const t = [...document.querySelectorAll("[data-v3-thumb]")].at(-1);
      const r = t.getBoundingClientRect();
      const col = document.querySelector(".v3-msgs").getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(document.querySelector(".v3-msgs")).paddingLeft) + parseFloat(getComputedStyle(document.querySelector(".v3-msgs")).paddingRight);
      return { w: r.width, h: r.height, col: col.width - pad, fit: getComputedStyle(t.querySelector("img")).objectFit };
    })()`);
    check(pic.fit === "contain" && Math.abs(pic.w / pic.h - 16 / 9) < 0.03, `a picture shows whole at its own shape (${Math.round(pic.w)}×${Math.round(pic.h)}, ${pic.fit})`);
    check(pic.w >= pic.col - 24, `a picture is as wide as the chat column (${Math.round(pic.w)} of ${Math.round(pic.col)} px)`);
    await chrome.page(`[...document.querySelectorAll("[data-v3-thumb]")].at(-1).scrollIntoView({ block: "center" })`);
    await sleep(200);
    await chrome.screenshot(NodePath.join(SHOTS, `picture-${size.name}.png`));
    await chrome.page(`[...document.querySelectorAll("[data-v3-thumb]")].at(-1).click()`);
    await chrome.until(`!!document.querySelector("[data-v3-lightbox] img")`, "the picture full screen");
    check(true, "a tap opens the picture full screen");
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await chrome.until(`!document.querySelector("[data-v3-lightbox]")`, "the full picture closing");

    // A small picture shows at its own size, never blown up to the column (Tim, 8 Dec).
    await ev(`
      const now = Date.now();
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="266" height="170"><rect width="266" height="170" fill="#533"/></svg>';
      const url = "data:image/svg+xml," + encodeURIComponent(svg);
      const rows = s.rows.concat([{ visibility: "local", item: { id: "small1", type: "user_message", text: "", streaming: false, parentItemId: null, messageId: "m-small1", startedAt: new Date(now - 5_000).toISOString(), updatedAt: new Date(now - 5_000).toISOString(), runId: "rs2", attachments: [{ id: "small1", type: "image", name: "small.png", mimeType: "image/png", sizeBytes: 900, url }] } }]);
      applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });
    `);
    const SMALL = `[...document.querySelectorAll("[data-v3-thumb]")].find((t) => t.querySelector("img")?.src.includes("266"))`;
    await chrome.page(`document.querySelector(".v3-msgs").scrollTop = 1e9`);
    await chrome.until(`(() => { const t = ${SMALL}; return !!t && t.hasAttribute("data-native"); })()`, "the small picture at its own size");
    const small = await chrome.page(`(() => { const r = ${SMALL}.getBoundingClientRect(); return { w: r.width, h: r.height }; })()`);
    check(Math.abs(small.w - 266) < 1 && Math.abs(small.h - 170) < 1, `a small picture keeps its own size (${Math.round(small.w)}×${Math.round(small.h)}, own 266×170)`);
    // The thread as it was, for the checks after this one.
    await ev(`applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows: s.rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });`);

    // Working: a spinner and a clock, no words; gone when the turn ends.
    check(!(await chrome.page(`!!document.querySelector("[data-v3-working]")`)), "no working clock while idle");
    await ev(`applyBridgeEvent({ type: "active", value: true, since: Date.now() - 65_000 });`);
    await chrome.until(`!!document.querySelector("[data-v3-working]")`, "the working clock");
    const first = await chrome.page(`document.querySelector("[data-v3-working]").textContent.trim()`);
    await sleep(1_200);
    const working = await chrome.page(`(() => { const w = document.querySelector("[data-v3-working]"); return { text: w.textContent.trim(), icon: !!w.querySelector("svg"), aria: w.getAttribute("aria-label") }; })()`);
    check(/^1m 0[5-9]s$/.test(first) && working.text !== first && /^1m \d\ds$/.test(working.text), `working clock ticks from the turn's start (${first} → ${working.text})`);
    check(working.icon && !/[a-z]{3,}/i.test(working.text), `icon and time only, no status words (${working.text})`);
    // Centred over the composer (Tim, 9 Dec), in the gap above it, clear of its words and buttons.
    const at = await chrome.page(`(() => { const w = document.querySelector("[data-v3-working]").getBoundingClientRect(); const c = document.querySelector("[data-v3-composer-frame]").getBoundingClientRect(); return { mid: w.left + w.width / 2, box: c.left + c.width / 2, bottom: w.bottom, top: c.top }; })()`);
    check(Math.abs(at.mid - at.box) < 2 && at.bottom <= at.top, `working clock centred over the composer (${Math.round(at.mid)} vs ${Math.round(at.box)}, ${Math.round(at.bottom)} ≤ ${Math.round(at.top)})`);
    await chrome.screenshot(NodePath.join(SHOTS, `thread-${size.name}.png`));
    // The spinner stays put while the clock gains or loses a digit (Tim, 9 Dec: 9s → 10s shifted it).
    const spinnerAt = async (text) => {
      const end = Date.now() + 5_000;
      while (Date.now() < end) {
        const at = await chrome.page(`(() => { const w = document.querySelector("[data-v3-working]"); if (!w || w.textContent.trim() !== ${JSON.stringify(text)}) return null; const r = w.querySelector("span").getBoundingClientRect(); const o = w.getBoundingClientRect(); return { x: r.left, y: r.top, w: o.width }; })()`); // the svg spins, so its own box wobbles: where the text starts is where the spinner ends
        if (at) return at;
        await sleep(50);
      }
      throw new Error(`the clock never showed ${text}`);
    };
    for (const [from, to, back] of [["9s", "10s", 8_200], ["59s", "1m 00s", 58_200]]) {
      await ev(`applyBridgeEvent({ type: "active", value: false, since: null });`);
      await ev(`applyBridgeEvent({ type: "active", value: true, since: Date.now() - ${back} });`);
      const a = await spinnerAt(from);
      const b = await spinnerAt(to);
      check(Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5, `the spinner stays put from ${from} to ${to} (${a.x.toFixed(1)} → ${b.x.toFixed(1)})`);
    }
    await ev(`applyBridgeEvent({ type: "active", value: false, since: null });`);
    await chrome.until(`!document.querySelector("[data-v3-working]")`, "the working clock going");
    check(true, "the working clock goes when the turn ends");

    // Top bar: no compact or reset; Settings has them, reset asks first.
    check(!(await chrome.page(`!!document.querySelector("[data-v3-top] [data-v3-compact], [data-v3-top] [data-v3-reset]")`)), "no compact or reset in the top bar");
    await chrome.click("[data-v3-settings]");
    await chrome.until(`!!document.querySelector("[data-lalala-settings] [data-lalala-settings-panel]")`, "settings", 30_000);
    await chrome.page(`(() => { const b = [...document.querySelectorAll("[data-lalala-settings-pages] button")].find((b) => b.textContent.trim().startsWith("Voice brain")); b?.click(); })()`);
    await chrome.until(`!!document.querySelector("[data-lalala-settings-reset-chat]")`, "reset chat in Settings", 20_000);
    check(await chrome.page(`!!document.querySelector("[data-lalala-settings-compact][aria-label='Compact chat now'] svg")`), "compact chat in Settings (icon button)");
    await chrome.page(`document.querySelector("[data-lalala-settings-reset-chat]").click()`);
    await chrome.until(`!!document.querySelector("[data-lalala-settings-reset-chat='confirm']")`, "reset asking first");
    const ask = await chrome.page(`document.querySelector("[data-lalala-settings-confirm]").closest("[data-lalala-settings-row]").textContent`);
    check(/are you sure/i.test(ask), "reset asks if you are sure before it resets");
    await chrome.screenshot(NodePath.join(SHOTS, `settings-reset-${size.name}.png`));
    await chrome.page(`document.querySelector("[aria-label='Keep the chat']").click()`);
    await chrome.until(`!document.querySelector("[data-lalala-settings-reset-chat='confirm']")`, "reset kept");
    check(true, "keeping the chat backs out of the reset");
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
