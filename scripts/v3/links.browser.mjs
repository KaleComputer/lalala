// lalala v3: links in chat messages (bare, <…> and markdown http(s)) are links: a click or tap opens
// them in a new tab, a right click still opens the message menu and opens no tab, a long press on touch
// opens neither (it is the phone's own), and a
// tap on a link in a reply never opens its agent. Starts its own lalala (temp state, its own port)
// and a headless, muted Chrome. Run: node scripts/v3/links.browser.mjs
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
    await chrome.page(seedSource({ turns: 6 }));
    await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 3`, "the seeded messages");
    const probe = `${server.url.replace(/\/$/, "")}/__link-probe`;
    await chrome.page(`(async () => {
      const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
      const s = bridgeState();
      const iso = (ms) => new Date(ms).toISOString();
      const now = Date.now();
      const rows = s.rows.filter((r) => !r.item.streaming).concat([
        { visibility: "local", item: { id: "lnk-u", type: "user_message", text: "open ${probe}/mine please", streaming: false, parentItemId: null, messageId: "m-lnk-u", startedAt: iso(now - 20_000), updatedAt: iso(now - 20_000), runId: "rl", attachments: [] } },
        { visibility: "local", item: { id: "lnk-a", type: "assistant_message", text: "[new topic] Here it is: ${probe}/bare. And [the doc](${probe}/md), or <${probe}/angle>.", streaming: false, parentItemId: null, startedAt: iso(now - 10_000), updatedAt: iso(now - 10_000), runId: "rl" } },
      ]);
      applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });
    })()`);
    await chrome.until(`document.querySelectorAll("[data-v3-link]").length >= 4`, "the links");
    const shown = await chrome.page(`(() => {
      const reply = [...document.querySelectorAll("[data-v3-message='assistant']")].at(-1);
      const mine = [...document.querySelectorAll("[data-v3-message='user']")].at(-1);
      const links = (el) => [...el.querySelectorAll("a[data-v3-link]")].map((a) => ({ text: a.textContent, href: a.getAttribute("href"), target: a.target, rel: a.rel }));
      return { reply: reply.querySelector("p").textContent, links: links(reply), mine: links(mine) };
    })()`);
    check(shown.reply === "Here it is: " + probe + "/bare. And the doc, or " + probe + "/angle.", `reply text: markdown shows its words, tags gone (${shown.reply})`);
    check(
      JSON.stringify(shown.links.map((l) => [l.text, l.href])) ===
        JSON.stringify([[probe + "/bare", probe + "/bare"], ["the doc", probe + "/md"], [probe + "/angle", probe + "/angle"]]),
      `bare, markdown and <…> links in a reply (${shown.links.map((l) => l.href).join(" ")})`,
    );
    check(shown.links.every((l) => l.target === "_blank" && /noopener/.test(l.rel)), "links open in a new tab, without the opener");
    check(shown.mine.length === 1 && shown.mine[0].href === probe + "/mine", "a link in the user's own message is a link too");

    const tabs = async () => (await chrome.cdp("Target.getTargets")).targetInfos.filter((t) => t.type === "page" && t.url.includes("__link-probe"));
    const linkAt = await chrome.page(`(() => { const a = document.querySelector("a[data-v3-link][href$='/md']"); a.scrollIntoView({ block: "center" }); const r = a.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    await sleep(200);
    await chrome.screenshot(NodePath.join(SHOTS, `links-${size.name}.png`));

    // A right click on a link: the message menu, no tab. A long press (touch): neither, it is the phone's.
    if (size.mobile) {
      check(!(await chrome.longPress(linkAt.x, linkAt.y)), "a long press on a link is left to the phone");
    } else {
      await chrome.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: linkAt.x, y: linkAt.y, button: "right", clickCount: 1 });
      await chrome.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: linkAt.x, y: linkAt.y, button: "right", clickCount: 1 });
    }
    if (!size.mobile) await chrome.until(`!!document.querySelector("[data-v3-message-menu]")`, "the menu on a link");
    await sleep(500);
    const menuShown = await chrome.page(`!!document.querySelector("[data-v3-message-menu]")`);
    check((await tabs()).length === 0 && menuShown === !size.mobile, size.mobile ? "a long press on a link opens no message menu and not the link" : "a right click on a link opens the message menu, not the link");
    await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await chrome.until(`!document.querySelector("[data-v3-message-menu]")`, "the menu closing");

    // A tap or click on a link: a new tab with it.
    if (size.mobile) {
      await chrome.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: linkAt.x, y: linkAt.y }] });
      await sleep(60);
      await chrome.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await chrome.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: linkAt.x, y: linkAt.y, button: "left", clickCount: 1 });
      await chrome.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: linkAt.x, y: linkAt.y, button: "left", clickCount: 1 });
    }
    let opened = [];
    for (let i = 0; i < 40 && opened.length === 0; i += 1) {
      await sleep(100);
      opened = await tabs();
    }
    check(opened.length === 1 && opened[0].url.endsWith("/__link-probe/md"), `a ${size.mobile ? "tap" : "click"} opens the link in a new tab (${opened.map((t) => t.url).join(" ") || "none"})`);
    check(await chrome.page(`location.pathname === "/" && !!document.querySelector("[data-v3-composer]")`), "the chat stays where it was");
    for (const tab of opened) await chrome.cdp("Target.closeTarget", { targetId: tab.targetId }).catch(() => {});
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
