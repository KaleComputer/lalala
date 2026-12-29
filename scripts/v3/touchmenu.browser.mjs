// lalala v3: on touch a long press on a message is the phone's own (it selects text; on a link or a
// picture, their menu), and the message menu (Reply, Copy) opens from a small button by the time.
// Tim, 29 Dec: both came up on his iPhone, one over the other. With a mouse nothing changes: no
// button, a right click opens the menu. Headless Chrome has no iOS selection menu: this checks that
// lalala stays out of the long press, not what the iPhone then shows.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome.
// Run: node scripts/v3/touchmenu.browser.mjs
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true },
  { name: "small phone", width: 320, height: 568, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
];
const MENU = `document.querySelector("[data-v3-message-menu]")`;
const failures = [];

async function run(server, size) {
  const lines = [];
  const check = (ok, what) => {
    if (!ok) failures.push(`${size.name}: ${what}`);
    lines.push(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  };
  const chrome = await launchChrome();
  try {
    const { cdp, page, until } = chrome;
    await chrome.size(size.width, size.height, size.mobile);
    await cdp("Page.addScriptToEvaluateOnNewDocument", {
      source: `${beforeLoadSource()}
        window.__copied = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => void window.__copied.push(t) } });`,
    });
    await chrome.navigate(server.url);
    await until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await page(seedSource({ turns: 20 }));
    const pic = `${server.url.replace(/\/$/, "")}/apple-touch-icon.png`;
    const seed = (streaming) => page(`(async () => {
      const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
      const s = bridgeState();
      const at = new Date().toISOString();
      const rows = s.rows.filter((r) => !r.item.streaming && !["tm-a", "tm-u", "tm-s"].includes(r.item.id)).concat([
        { visibility: "local", item: { id: "tm-a", type: "assistant_message", text: "The words to **hold** on, with [a link](${pic}?link).\\n\\n![a picture](${pic})", streaming: false, parentItemId: null, startedAt: at, updatedAt: at, runId: "tm" } },
        { visibility: "local", item: { id: "tm-u", type: "user_message", text: "my own words", streaming: false, parentItemId: null, messageId: "m-tm-u", startedAt: at, updatedAt: at, runId: "tm2", attachments: [] } },
        ...(${streaming} ? [{ visibility: "local", item: { id: "tm-s", type: "assistant_message", text: "Still being written", streaming: true, parentItemId: null, startedAt: at, updatedAt: at, runId: "tm3" } }] : []),
      ]);
      applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });
    })()`);
    await seed(true);
    await until(`!!document.querySelector("[data-v3-md-img]")?.naturalWidth && document.body.innerText.includes("Still being written")`, "the messages");
    await page(`document.querySelector("[data-v3-message][data-streaming]").dataset.probe = ""`);
    check(await page(`!document.querySelector("[data-probe] [data-v3-message-actions]")`), "a reply still being written has no button yet");
    await seed(false);
    await until(`!document.querySelector("[data-v3-message][data-streaming]")`, "the reply gone");
    await sleep(300);

    const REPLY = `[...document.querySelectorAll("[data-v3-message='assistant']")].at(-1)`;
    const MINE = `[...document.querySelectorAll("[data-v3-message='user']")].at(-1)`;
    const at = (el) => page(`(async () => { const el = ${el}; el.scrollIntoView({ block: "center" }); await new Promise((r) => setTimeout(r, 200)); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + Math.min(r.height, 40) / 2]; })()`);
    const touch = (type, points) => cdp("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const tap = async (point) => {
      await touch("touchStart", [point]);
      await sleep(50);
      await touch("touchEnd", []);
      await sleep(250);
      return page(`!!${MENU}`);
    };

    if (!size.mobile) {
      check(await page(`[...document.querySelectorAll("[data-v3-message-actions]")].every((b) => b.getClientRects().length === 0)`), "no button with a mouse");
      const [x, y] = await at(`${REPLY}.querySelector("p")`);
      for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x, y, button: "right", clickCount: 1 });
      await until(`!!${MENU}`, "the menu on a right click");
      const menu = await page(`(() => { const r = ${MENU}.getBoundingClientRect(); return [r.x, r.y, document.activeElement.dataset.v3MenuItem]; })()`);
      check(Math.abs(menu[0] - x) <= 1 && Math.abs(menu[1] - y) <= 1 && menu[2] === "reply", `a right click opens the menu at the pointer, Reply first (${menu.join(", ")})`);
      await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: 700, y: 300, deltaX: 0, deltaY: -200 });
      await until(`!${MENU}`, "the menu closing on a scroll");
      check(true, "a scroll closes it");
      return;
    }

    // A long press: on words, a link, a picture, the user's own words.
    for (const [what, el] of [["words", `${REPLY}.querySelector("strong")`], ["a link", `${REPLY}.querySelector("a")`], ["a picture", `${REPLY}.querySelector("img")`], ["the user's own words", `${MINE}.querySelector("p")`]]) {
      const taken = await chrome.longPress(...(await at(el)));
      check(!taken && !(await page(`!!${MENU}`)), `a long press on ${what} opens no lalala menu and is left to the phone`);
    }
    const css = await page(`[...${REPLY}.querySelectorAll("p, a, strong, button.v3-md-pic")].concat(${MINE}.querySelector("p")).map((e) => { const s = getComputedStyle(e); return s.userSelect; })`);
    check(css.every((v) => v === "auto" || v === "text"), `the words can be selected (${[...new Set(css)].join(", ")})`);

    // The button.
    const button = await page(`(() => {
      const one = (m) => { const b = m.querySelector("[data-v3-message-actions]"); const r = b.getBoundingClientRect(); const row = m.closest(".v3-row"); const words = [...m.querySelectorAll("p, .v3-md, .v3-plate")].map((e) => e.getBoundingClientRect().bottom);
        const h = row.offsetHeight; b.style.display = "none"; const without = row.offsetHeight; b.style.display = "";
        return { tag: b.tagName, label: b.getAttribute("aria-label"), popup: b.getAttribute("aria-haspopup"), open: b.getAttribute("aria-expanded"), w: r.width, h: r.height, left: r.left, right: r.right, over: Math.max(...words) - r.top, moves: h - without }; };
      return [one(${REPLY}), one(${MINE})];
    })()`);
    for (const [index, b] of button.entries()) {
      const whose = index === 0 ? "a reply" : "the user's message";
      check(b.tag === "BUTTON" && b.label === "Message actions" && b.popup === "menu" && b.open === "false", `${whose}: a real button, named, that says it opens a menu`);
      check(b.w >= 44 && b.h >= 44 && b.left >= 0 && b.right <= size.width, `${whose}: ${b.w}×${b.h} px to tap, on the screen`);
      check(b.over <= 0.5 && b.moves === 0, `${whose}: never over its words, takes no room (${b.over.toFixed(1)}, ${b.moves})`);
    }
    check(await page(`document.documentElement.scrollWidth <= innerWidth && document.querySelector("[data-v3-list]").scrollWidth <= document.querySelector("[data-v3-list]").clientWidth`), "nothing scrolls sideways");
    await chrome.screenshot(NodePath.join(SHOTS, `touchmenu-${size.name.replace(" ", "-")}-button.png`));

    for (const [whose, m] of [["a reply", REPLY], ["the user's message", MINE]]) {
      const b = `${m}.querySelector("[data-v3-message-actions]")`;
      const tapIt = async () => tap(await at(b));
      check(await tapIt(), `${whose}: a tap opens the menu`);
      const open = await page(`(() => { const r = ${MENU}.getBoundingClientRect(); return { items: [...${MENU}.querySelectorAll("[role=menuitem]")].map((i) => i.dataset.v3MenuItem), expanded: ${b}.getAttribute("aria-expanded"), focus: document.activeElement.dataset.v3MenuItem, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight }; })()`);
      check(open.items.join() === "reply,copy" && open.expanded === "true" && open.focus === "reply" && open.inside, `${whose}: Reply and Copy, on the screen, focus on Reply (${JSON.stringify(open)})`);
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
      check(await page(`document.activeElement.dataset.v3MenuItem === "copy"`), `${whose}: the arrow keys move through it`);
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await until(`!${MENU}`, "the menu closing");
      check(await page(`document.activeElement === ${b} && ${b}.getAttribute("aria-expanded") === "false"`), `${whose}: Escape closes it and gives the button the focus back`);
      await tapIt();
      check(!(await tapIt()), `${whose}: a second tap closes it`);
      await tapIt();
      await touch("touchStart", [[size.width / 2, 120]]);
      await touch("touchEnd", []);
      await sleep(150);
      check(!(await page(`!!${MENU}`)), `${whose}: a tap elsewhere closes it`);
    }

    // Scrolling, also from the button itself.
    for (const [what, el] of [["the words", `${REPLY}.querySelector("strong")`], ["the button", `${REPLY}.querySelector("[data-v3-message-actions]")`]]) {
      const [x, y] = await at(el);
      const top = await page(`document.querySelector("[data-v3-list]").scrollTop`);
      await touch("touchStart", [[x, y]]);
      for (let n = 1; n <= 8; n += 1) {
        await touch("touchMove", [[x, y + n * 20]]);
        await sleep(16);
      }
      await touch("touchEnd", []);
      await sleep(400);
      const now = await page(`document.querySelector("[data-v3-list]").scrollTop`);
      check(top - now > 80 && !(await page(`!!${MENU}`)), `a drag that starts on ${what} scrolls the chat (${Math.round(top - now)} px) and opens no menu`);
    }

    // What the menu does.
    await tap(await at(`${MINE}.querySelector("[data-v3-message-actions]")`));
    await chrome.screenshot(NodePath.join(SHOTS, `touchmenu-${size.name.replace(" ", "-")}-open.png`));
    if (!(await page(`!!${MENU}`))) await tap(await at(`${MINE}.querySelector("[data-v3-message-actions]")`));
    await tap(await page(`(() => { const r = document.querySelector("[data-v3-menu-item='copy']").getBoundingClientRect(); return [r.x + 30, r.y + r.height / 2]; })()`));
    check((await page(`JSON.stringify(window.__copied)`)) === JSON.stringify(["my own words"]) && !(await page(`!!${MENU}`)), "Copy copies the message's words and closes the menu");
    // With words being typed the cursor stays (the phone's keyboard with it).
    await page(`document.querySelector("[data-v3-composer] textarea").focus()`);
    await page(`${REPLY}.querySelector("[data-v3-message-actions]").click()`);
    await until(`!!${MENU}`, "the menu while typing");
    check(await page(`document.activeElement === document.querySelector("[data-v3-composer] textarea")`), "opened while typing, the cursor stays in the field");
    await tap(await page(`(() => { const r = document.querySelector("[data-v3-menu-item='reply']").getBoundingClientRect(); return [r.x + 30, r.y + r.height / 2]; })()`));
    check(await page(`/The words to/.test(document.querySelector("[data-v3-reply]")?.textContent ?? "") && !${MENU}`), "Reply puts the message over the composer as a quote");
  } finally {
    await chrome.close();
    console.log(`\n${size.name} (${size.width}×${size.height})\n${lines.join("\n")}`);
  }
}

const server = await startServer(root);
try {
  await Promise.all(SIZES.map((size) => run(server, size)));
} finally {
  await server.stop();
}
if (failures.length > 0) {
  console.error(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nok");
