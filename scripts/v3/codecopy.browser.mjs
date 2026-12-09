// lalala v3: every code block in a reply has a copy button, top right (Tim, 9 Dec: "why is there no
// copy button in the markdown block here in the lalala chat?"). Icon only: copy, then a check. A click
// or tap puts the block's raw text on the clipboard (on a plain-http page too, the phone on the LAN),
// opens no menu or agent, and nothing in the chat moves when the icon changes.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome. Desktop and phone.
// Run: node scripts/v3/codecopy.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SIZES = [
  { name: "phone", width: 393, height: 852, mobile: true },
  { name: "desktop", width: 1440, height: 900, mobile: false },
];
const CODE = 'const greeting = "hi <there> & you";\nconsole.log(greeting); // a long line that runs well past the edge of a phone screen, so it scrolls';
const SHORT = "npm run check";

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
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await chrome.page(seedSource({ turns: 4 }));
    await chrome.until(`document.querySelectorAll("[data-v3-message]").length > 3`, "the seeded messages");
    await chrome.page(`(async () => {
      const { applyBridgeEvent, bridgeState } = await import("/src/t3/bridge.ts");
      const s = bridgeState();
      const iso = (ms) => new Date(ms).toISOString();
      const now = Date.now();
      const text = "Here:\\n\\n\`\`\`js\\n" + ${JSON.stringify(CODE)} + "\\n\`\`\`\\n\\nand\\n\\n\`\`\`\\n" + ${JSON.stringify(SHORT)} + "\\n\`\`\`";
      const rows = s.rows.filter((r) => !r.item.streaming).concat([
        { visibility: "local", item: { id: "cc-a", type: "assistant_message", text, streaming: false, parentItemId: null, startedAt: iso(now - 10_000), updatedAt: iso(now - 10_000), runId: "rc" } },
      ]);
      applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: s.workspaceRoot, shell: s.shell, rows, context: null, asks: [], agents: s.agents, inbox: { items: [], digestAt: null } });
    })()`);
    await chrome.until(`document.querySelectorAll(".v3-md-copy").length >= 2`, "the copy buttons");
    // Records what reaches the clipboard, by either road.
    await chrome.page(`(() => {
      window.__copied = [];
      if (navigator.clipboard) navigator.clipboard.writeText = async (t) => { window.__copied.push(["api", t]); };
      document.addEventListener("copy", () => { const el = document.activeElement; window.__copied.push(["exec", el && "value" in el ? el.value : ""]); }, true);
    })()`);

    const layout = `(() => {
      const reply = [...document.querySelectorAll("[data-v3-message='assistant']")].at(-1);
      const r = (el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map((n) => Math.round(n * 10) / 10); };
      const blocks = [...reply.querySelectorAll(".v3-md-code")];
      return {
        reply: r(reply),
        blocks: blocks.map((b) => ({ block: r(b.querySelector("pre")), button: r(b.querySelector(".v3-md-copy")), icon: b.querySelector(".v3-md-copy").getAttribute("aria-label"), label: b.querySelector(".v3-md-copy").textContent })),
        scrolls: blocks[0].querySelector("pre").scrollWidth > blocks[0].querySelector("pre").clientWidth,
        width: document.documentElement.scrollWidth <= innerWidth,
      };
    })()`;
    await chrome.page(`[...document.querySelectorAll("[data-v3-message='assistant']")].at(-1).scrollIntoView({ block: "center" })`);
    await sleep(300);
    const before = await chrome.page(layout);
    for (const [at, b] of before.blocks.entries()) {
      const [bl, bt, bw] = b.block;
      const [x, y, w, h] = b.button;
      check(x + w <= bl + bw + 0.5 && x + w >= bl + bw - 8 && y >= bt && y <= bt + 8, `block ${at + 1}: the button sits top right inside it (${JSON.stringify(b)})`);
      check(w >= 32 && h >= 32, `block ${at + 1}: a ${w}×${h} target, big enough for a finger`);
      check(b.label === "" && b.icon === "Copy code", `block ${at + 1}: icon only, no words`);
    }
    if (size.mobile) check(before.scrolls, "the long line scrolls inside its block");
    check(before.width, "the page never gets wider than the screen");
    await chrome.screenshot(NodePath.join(SHOTS, `codecopy-${size.name}.png`));

    const tap = async (index) => {
      const at = await chrome.page(`(() => { const b = document.querySelectorAll(".v3-md-copy")[${index}].getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
      if (size.mobile) {
        await chrome.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] });
        await sleep(60);
        await chrome.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else {
        await chrome.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 });
        await chrome.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 });
      }
    };

    // Secure page (localhost): the clipboard API, the raw text.
    await tap(0);
    await chrome.until(`document.querySelectorAll(".v3-md-copy")[0].hasAttribute("data-copied")`, "the check");
    const after = await chrome.page(layout);
    const copied = await chrome.page(`window.__copied`);
    check(JSON.stringify(copied) === JSON.stringify([["api", CODE]]), `copies the block's raw text (${JSON.stringify(copied)})`);
    check(after.blocks[0].icon === "Copied", "the icon turns into a check");
    check(JSON.stringify(after.reply) === JSON.stringify(before.reply) && JSON.stringify(after.blocks.map((b) => [b.block, b.button])) === JSON.stringify(before.blocks.map((b) => [b.block, b.button])), "nothing moves when it does");
    await chrome.screenshot(NodePath.join(SHOTS, `codecopy-${size.name}-copied.png`));
    check(await chrome.page(`!document.querySelector("[data-v3-message-menu]") && location.pathname === "/"`), "a tap opens no menu and leaves the chat where it was");
    await chrome.until(`!document.querySelectorAll(".v3-md-copy")[0].hasAttribute("data-copied")`, "the copy icon again", 4_000);
    check(true, "back to the copy icon after a moment");

    // A plain-http page (the phone on the LAN): no clipboard API, the hidden-textarea copy.
    await chrome.page(`(() => { window.__copied = []; Object.defineProperty(window, "isSecureContext", { value: false, configurable: true }); })()`);
    await tap(1);
    await sleep(300);
    const plain = await chrome.page(`window.__copied`);
    check(JSON.stringify(plain) === JSON.stringify([["exec", SHORT]]), `on a plain-http page too (${JSON.stringify(plain)})`);
    check(await chrome.page(`!document.querySelector("body > textarea")`), "leaves nothing behind");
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
