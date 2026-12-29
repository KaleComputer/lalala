// lalala v3: a tap on a picture in a reply opens it in the chat's full view, never in a new tab (Tim,
// 27 Dec); there a pinch, the wheel or a double tap zooms, a drag moves it, a swipe flips to the
// message's next picture, and a tap beside it closes it. The page itself never zooms, and a long press
// (right click) on the picture still opens the message menu. Starts its own lalala (temp state, its
// own port) and a headless, muted Chrome per size. Run: node scripts/v3/pictures.browser.mjs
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
    await cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    await chrome.navigate(server.url);
    await until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await page(seedSource({ turns: 6 }));
    // Two pictures in one reply, wide and tall, served by this lalala.
    const pics = ["/og.png", "/apple-touch-icon.png"].map((path) => server.url.replace(/\/$/, "") + path);
    await page(`(async () => {
      const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
      const s = bridgeState();
      const at = new Date().toISOString();
      const rows = s.rows.filter((r) => !r.item.streaming).concat([{ visibility: "local", item: { id: "pics", type: "assistant_message", text: "Here they are.\\n\\n![wide one](${pics[0]})\\n\\n![small one](${pics[1]})", streaming: false, parentItemId: null, startedAt: at, updatedAt: at, runId: "rl" } }]);
      applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });
    })()`);
    await until(`(() => { const i = [...document.querySelectorAll("[data-v3-md-img]")]; return i.length === 2 && i.every((x) => x.complete && x.naturalWidth > 0); })()`, "the pictures");
    const tabs = async () => (await cdp("Target.getTargets")).targetInfos.filter((t) => t.type === "page").length;
    const before = await tabs();

    const touch = (type, points) => cdp("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const mouse = (type, x, y, more = {}) => cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...more });
    const tap = async (x, y) => {
      if (size.mobile) {
        await touch("touchStart", [[x, y]]);
        await touch("touchEnd", []);
      } else {
        await mouse("mousePressed", x, y, { buttons: 1 });
        await mouse("mouseReleased", x, y);
      }
    };
    const drag = async (from, to) => {
      const steps = [1, 2, 3, 4].map((n) => [from[0] + ((to[0] - from[0]) * n) / 4, from[1] + ((to[1] - from[1]) * n) / 4]);
      if (size.mobile) {
        await touch("touchStart", [from]);
        for (const at of steps) await touch("touchMove", [at]);
        await touch("touchEnd", []);
      } else {
        await mouse("mousePressed", ...from, { buttons: 1 });
        for (const at of steps) await mouse("mouseMoved", ...at, { buttons: 1 });
        await mouse("mouseReleased", ...to);
      }
    };
    const inChat = () => page(`(async () => { const p = document.querySelector("[data-v3-md-pic]"); p.scrollIntoView({ block: "center" }); await new Promise((r) => setTimeout(r, 250)); const r = p.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const full = () => page(`(() => { const i = document.querySelector("[data-v3-lightbox] img"); if (!i) return null; const r = i.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, src: i.getAttribute("src"), page: visualViewport.scale }; })()`);
    const open = `!!document.querySelector("[data-v3-lightbox] img")`;
    const settled = `(() => { const i = document.querySelector("[data-v3-lightbox] img"); return !!i && i.complete && i.naturalWidth > 0; })()`;
    const mid = [size.width / 2, size.height / 2];
    const near = (a, b, by = 2) => Math.abs(a - b) <= by;

    // A right click opens the message menu, a long press on touch does not (it is the phone's); neither opens the picture.
    let at = await inChat();
    if (size.mobile) {
      check(!(await chrome.longPress(...at)), "a long press on a picture is left to the phone");
    } else {
      await mouse("mousePressed", ...at, { button: "right" });
      await mouse("mouseReleased", ...at, { button: "right" });
    }
    if (!size.mobile) await until(`!!document.querySelector("[data-v3-message-menu]")`, "the message menu");
    await sleep(400);
    const menuShown = await page(`!!document.querySelector("[data-v3-message-menu]")`);
    check(!(await page(open)) && menuShown === !size.mobile, size.mobile ? "a long press on a picture opens no message menu and not the picture" : "a right click on a picture opens the message menu, not the picture");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await until(`!document.querySelector("[data-v3-message-menu]")`, "the menu closing");

    at = await inChat();
    await tap(...at);
    await until(settled, "the full view");
    await sleep(400);
    const fit = await full();
    check((await tabs()) === before, "a tap opens the picture in the app, no new tab");
    check(fit.src === pics[0] && fit.x >= 0 && fit.x + fit.w <= size.width + 1 && fit.y >= 0 && fit.y + fit.h <= size.height + 1, `it fits the screen (${Math.round(fit.w)}×${Math.round(fit.h)})`);

    // Pinch (touch) or a trackpad pinch (ctrl + wheel).
    if (size.mobile) {
      await touch("touchStart", [[mid[0] - 40, mid[1]], [mid[0] + 40, mid[1]]]);
      for (const d of [60, 80, 100, 120]) await touch("touchMove", [[mid[0] - d, mid[1]], [mid[0] + d, mid[1]]]);
      await touch("touchEnd", []);
    } else for (let n = 0; n < 4; n += 1) await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: mid[0], y: mid[1], deltaX: 0, deltaY: -28, modifiers: 2 });
    await sleep(150);
    const pinched = await full();
    check(near(pinched.w / fit.w, size.mobile ? 3 : Math.exp(1.12), 0.1), `a pinch zooms the picture (${(pinched.w / fit.w).toFixed(2)}×)`);
    check(near(pinched.page, 1, 0.001), "the page itself never zooms");
    await chrome.screenshot(NodePath.join(SHOTS, `chat-picture-${size.name}.png`));

    await drag(mid, [mid[0] + 60, mid[1]]);
    await sleep(100);
    const moved = await full();
    check(near(moved.x - pinched.x, 60) && near(moved.w, pinched.w), `a drag moves the zoomed picture (${Math.round(moved.x - pinched.x)} px)`);
    for (let n = 0; n < 8; n += 1) await drag([mid[0] - 150, mid[1] + 60], [mid[0] + 180, mid[1] + 60]);
    const edge = await full();
    check(near(edge.x, 0) && edge.src === pics[0], `it stops at the picture's edge and never flips while zoomed (${Math.round(edge.x)} px)`);

    // Double tap: back to fitted, then in again.
    await sleep(400);
    await tap(...mid);
    await tap(...mid);
    await sleep(100);
    check(near((await full()).w, fit.w), "a double tap on a zoomed picture fits it again");
    await sleep(400);
    await tap(...mid);
    await tap(...mid);
    await sleep(100);
    check(near((await full()).w / fit.w, 2, 0.02), "a double tap zooms in 2×");
    await sleep(400);
    await tap(...mid);
    await tap(...mid);
    await sleep(400);
    await tap(...mid);
    await sleep(450);
    check(await page(open), "one tap on the picture keeps it open");

    if (!size.mobile) {
      await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: mid[0], y: mid[1], deltaX: 0, deltaY: -50 });
      await sleep(100);
      check((await full()).w > fit.w * 1.1, "the mouse wheel zooms");
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
    } else await drag([mid[0] + 100, mid[1]], [mid[0] - 60, mid[1]]);
    await until(settled, "the next picture");
    await sleep(300);
    const next = await full();
    check(next.src === pics[1] && near(next.x + next.w / 2, mid[0]) && !(await page(`document.querySelector("[data-v3-lightbox]").hasAttribute("data-zoomed")`)), `${size.mobile ? "a swipe" : "the arrow key"} flips to the reply's next picture, fitted`);

    await tap(mid[0], size.height - 60);
    await until(`!document.querySelector("[data-v3-lightbox]")`, "the full view closing");
    check(true, "a tap beside the picture closes it");
    await sleep(300);
    check((await tabs()) === before && !(await page(open)) && (await page(`location.pathname === "/"`)), "the chat stays where it was, no tab ever opened");
  } catch (error) {
    failures.push(`${size.name}: ${error.message}`);
  } finally {
    console.log(`\n${size.name} (${size.width}×${size.height})\n${lines.join("\n")}`);
    await chrome.close();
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
