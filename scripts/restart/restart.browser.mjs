// An open page notices that its server restarted (30 Dec: a finished card never appeared on Tim's page
// and `[show: …]` did nothing, for hours, while his messages still went through). Its new and changed
// cards come within seconds and later edits too, without a reload over something typed, a note in a
// card or a running call; a tab brought back from the browser's cache, whose first connect the server
// refuses, recovers the same way; a shown card the page doesn't know yet is fetched, then jumped to.
// Starts its own lalala (temp cards and layout, its own port) and a headless, muted Chrome each.
// Run: node scripts/restart/restart.browser.mjs [typed|call|restored|show|idle|blocked|repacked|silent …] (none: all, side by side)
import { spawn } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "../v3/fixture.mjs";
import { launchChrome, sleep, startServer } from "../v3/lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const FIELD = `document.querySelector("[data-v3-composer] textarea")`;
/** "Within seconds", with room for a busy computer. */
const SOON = 20_000;

const cards = (...more) => `import { CanvasCard } from "./CanvasCard";
import { Note } from "./Note";
import { Board } from "./Board";
import { Mixed } from "./Mixed";
export default function Cards() {
  return (
    <>
      <CanvasCard id="note" title="Note" at={{ x: 12, y: 60, w: 320, h: 200 }}><Note /></CanvasCard>
      <CanvasCard id="board" title="Board" at={{ x: 12, y: 280, w: 320, h: 200 }}><Board /><Mixed /></CanvasCard>
      ${more.map((id, i) => `<CanvasCard id="${id}" title="${id}" at={{ x: ${2400 + i * 400}, y: 60, w: 320, h: 200 }}><p data-new="${id}">new</p></CanvasCard>`).join("\n      ")}
    </>
  );
}
`;
const NOTE = `import { useState } from "react";
export function Note() {
  const [text, setText] = useState("");
  return <textarea data-note="" value={text} onChange={(event) => setText(event.target.value)} />;
}
`;
const BOARD = `import data from "./boardData.json";
export function Board() {
  return <p data-board="">{data.words}</p>;
}
`;
/** Exports more than its component: React can't swap it in place, the entry has to take the new version. */
const MIXED = (words) => `export const words = ${JSON.stringify(words)};
import "./mixed.css";
export function Mixed() {
  return <p data-mixed="">{words}</p>;
}
`;
const has = (id) => `!!globalThis.__lalalaCanvases?.where?.(${JSON.stringify(id)})`;

const SCENES = {
  /** Words in the chat box, a note in a card he left: everything comes in place. */
  async typed({ server, chrome, check, write, came }) {
    await openCanvas(chrome);
    await type(chrome, "[data-note]", "do not lose me");
    await chrome.page(`document.activeElement.blur()`);
    await chrome.page(`window.__same = true`);
    // Another card keeps the same words: that saves nothing of this note.
    await chrome.page(`localStorage.setItem("lalala:card:board", JSON.stringify({ note: "do not lose me" }))`);
    // A card edited while it is open has another address than the restarted server gives it.
    write("Note.tsx", NOTE.replace("<textarea", '<textarea data-edited=""'));
    check(await came(`document.querySelector("[data-note][data-edited]")?.value === "do not lose me"`), "an edit of the note's own card keeps the note");
    await server.restart(() => {
      write("index.tsx", cards("fresh"));
      write("boardData.json", JSON.stringify({ words: "after" }));
      write("mixed.css", "[data-mixed] { color: rgb(4, 5, 6); }");
    });
    check(await came(has("fresh")), "a card added during the restart is on the open canvas");
    check(await came(`document.querySelector("[data-board]")?.textContent === "after"`), "a card changed during the restart shows the change");
    check(await came(`getComputedStyle(document.querySelector("[data-mixed]")).color === "rgb(4, 5, 6)"`), "and a stylesheet changed during it");
    write("index.tsx", cards("fresh", "later"));
    check(await came(has("later")), "a card added after the restart comes too");
    write("boardData.json", JSON.stringify({ words: "after that" }));
    check(await came(`document.querySelector("[data-board]")?.textContent === "after that"`), "and so does a card changed after it");
    write("Mixed.tsx", MIXED("two"));
    check(await came(`document.querySelector("[data-mixed]")?.textContent === "two"`), "also one whose file exports more than the card");
    await sleep(2500);
    check((await chrome.page(`window.__same === true && document.querySelector("[data-note]").value`)) === "do not lose me", "the page never reloaded, and the note in the card is still there");
    // Once the note is gone the page takes the server's newer code with one reload.
    await clear(chrome, "[data-note]");
    check(await came(`window.__same === undefined`), "with nothing typed any more it reloads by itself");
  },
  /** Nothing typed: one reload, back on the same canvas, the chat box's words kept. */
  async idle({ server, chrome, check, write, came }) {
    await type(chrome, "[data-v3-composer] textarea", "half a thought");
    await openCanvas(chrome);
    await chrome.page(`window.__same = true`);
    await server.restart(() => write("index.tsx", cards("fresh")));
    check(await came(`${has("fresh")} && window.__same === undefined`), "an idle page reloads and has the new card");
    await chrome.page(`window.__same = true`);
    await sleep(4000);
    check(await chrome.page(`window.__same === true`), "it reloads once, not again and again");
    await chrome.page(`document.querySelector('[data-v3-tab="chat"]').click()`);
    check(await came(`${FIELD}?.value === "half a thought"`), "the unsent words are still in the chat box");
  },
  /** A tab the browser restores runs the old server's connect code; its first connect is refused. */
  async restored({ server, chrome, check, write, came, refused }) {
    await chrome.navigate("about:blank");
    await server.restart();
    const { entries, currentIndex } = await chrome.cdp("Page.getNavigationHistory");
    refused.length = 0;
    await chrome.cdp("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1].id });
    await chrome.until(`!!document.querySelector('[data-v3-tab="canvas"]')`, "the tabs");
    await openCanvas(chrome);
    check(refused.length > 0, "the restored tab's first connect is refused (the case of 30 Dec)");
    write("index.tsx", cards("fresh"));
    check(await came(has("fresh")), "a card added now reaches the restored tab");
    await server.restart(() => write("index.tsx", cards("fresh", "second")));
    check(await came(has("second")), "and one added during the next restart as well");
  },
  /** A call goes on through the restart. */
  async call({ server, chrome, check, write, came }) {
    await chrome.until(`!!document.querySelector("[data-v3-call]")`, "the call button");
    await chrome.click("[data-v3-call]");
    await chrome.until(`!!document.querySelector("[data-v3-call-end]")`, "the call", 30_000);
    const live = `(async () => (await import("/src/voice/phoneUpdate.ts")).isCallLive())()`;
    await chrome.until(live, "the live call");
    await openCanvas(chrome);
    await chrome.page(`window.__same = true`);
    await server.restart(() => write("index.tsx", cards("fresh")));
    check(await came(has("fresh")), "a new card is there during the call");
    await sleep(2500);
    check((await chrome.page(live)) && (await chrome.page(`window.__same === true`)), "the call is still on, the page never reloaded");
  },
  /** `[show: …]` for a card the page has never heard of, with its updates lost. */
  async show({ server, chrome, check, write, came }) {
    await openCanvas(chrome);
    await type(chrome, "[data-note]", "do not lose me");
    await chrome.page(`document.querySelector('[data-v3-tab="chat"]').click()`);
    await chrome.page(seedSource({ turns: 3 }));
    // Typed words keep the page from reloading; every live update is lost on the way.
    await type(chrome, "[data-v3-composer] textarea", "still writing");
    await chrome.page(`window.__same = true; (async () => {
      const { createHotContext } = await import("/@vite/client");
      createHotContext("/test").on("vite:beforeUpdate", (p) => { if (!window.__shown) p.updates.length = 0; });
    })()`);
    write("index.tsx", cards("fresh"));
    await sleep(2500);
    check(!(await chrome.page(has("fresh"))), "the page doesn't know the card");
    await chrome.page(`(async () => {
      window.__shown = true;
      const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
      const at = new Date().toISOString();
      applyBridgeEvent({ type: "row", row: { visibility: "local", item: { id: "show1", type: "assistant_message", text: "Here it is. [show: fresh]", streaming: false, parentItemId: null, startedAt: at, updatedAt: at, runId: "rshow" } } });
    })()`);
    check(await came(`globalThis.__lalalaCanvases?.inView?.("fresh") === true`), "[show: …] fetches the card, then jumps to it");
    check(await chrome.page(`window.__same === true`), "without a reload");
    void server;
  },
  /** The restarted server bundled its packages anew: a card in place would bring a second React. */
  async repacked({ server, chrome, check, write, came }) {
    await openCanvas(chrome);
    await type(chrome, "[data-note]", "do not lose me");
    await chrome.page(`window.__same = true`);
    await server.restart(() => {
      const meta = NodePath.join(process.env.LALALA_VITE_CACHE_DIR, "deps/_metadata.json");
      const text = NodeFS.readFileSync(meta, "utf8");
      const { browserHash } = JSON.parse(text);
      NodeFS.writeFileSync(meta, text.replaceAll(browserHash, "0badcafe"));
      write("index.tsx", cards("fresh"));
    });
    await sleep(5000);
    check(await chrome.page(`window.__same === true && document.querySelector("[data-note]")?.value === "do not lose me"`), "the open cards stay whole while the note waits");
    await clear(chrome, "[data-note]");
    check(await came(`window.__same === undefined && ${has("fresh")}`), "then it reloads and has the new card");
  },
  /** A connection that died without a word (sleep, a tunnel): the page finds out by itself. */
  async silent({ chrome, check, write, came }) {
    await openCanvas(chrome);
    await type(chrome, "[data-note]", "do not lose me");
    await chrome.page(`window.__same = true; window.__mute = true`);
    write("index.tsx", cards("fresh"));
    await sleep(1500);
    check(!(await chrome.page(has("fresh"))), "the dead connection brings nothing");
    // New connections work again; the old one stays silent.
    await chrome.page(`window.__mute = false; for (const s of window.__sockets) s.dead = true`);
    check(await came(has("fresh")), "the page notices, connects again and gets the card it missed");
    check(await chrome.page(`window.__sockets.length > 1 && window.__sockets.slice(0, -1).every((s) => s.readyState >= 2)`), "only the new connection is left open");
    check((await chrome.page(`window.__same === true && document.querySelector("[data-note]").value`)) === "do not lose me", "without a reload, the note still there");
  },
  /** A proxy that lets no live connection through: the page works on, and never reloads for it. */
  async blocked({ chrome, check }) {
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", {
      source: `const Real = WebSocket; globalThis.WebSocket = class extends Real { constructor(url, p) { super(p === "vite-hmr" ? "ws://127.0.0.1:9/" : url, p); } };`,
    });
    await chrome.cdp("Page.reload");
    await sleep(500);
    await chrome.until(`!!document.querySelector('[data-v3-tab="canvas"]')`, "the tabs");
    await chrome.page(`window.__same = true`);
    await sleep(8000);
    check(await chrome.page(`window.__same === true`), "a page that can never connect doesn't reload over and over");
  },
};

async function openCanvas(chrome) {
  await chrome.page(`document.querySelector('[data-v3-tab="canvas"]').click()`);
  await chrome.until(`!!document.querySelector("[data-note]") && !!document.querySelector("[data-board]")`, "the cards");
}
async function type(chrome, selector, text) {
  await chrome.until(`!!document.querySelector(${JSON.stringify(selector)})`, selector);
  await chrome.page(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  await chrome.cdp("Input.insertText", { text });
}
async function clear(chrome, selector) {
  await chrome.page(`(() => { const f = document.querySelector(${JSON.stringify(selector)}); f.focus(); f.select(); })()`);
  await chrome.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await chrome.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
}

async function scene(name) {
  const failures = [];
  const check = (ok, what) => {
    if (!ok) failures.push(what);
    console.log(`${ok ? "  ok  " : "  FAIL"} ${name}: ${what}`);
  };
  const server = await startServer(root, { cards: cards() });
  // The browser's back/forward cache would bring the page back running; a restored tab starts anew.
  const chrome = await launchChrome({
    args: ["--disable-features=BackForwardCache", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  });
  try {
    const write = (file, text) => NodeFS.writeFileSync(NodePath.join(server.temp, "cards", file), text);
    write("Note.tsx", NOTE);
    write("Board.tsx", BOARD);
    write("Mixed.tsx", MIXED("one"));
    write("mixed.css", "[data-mixed] { color: rgb(1, 2, 3); }");
    write("boardData.json", JSON.stringify({ words: "before" }));
    const came = (expression) =>
      chrome.until(expression, name, SOON).then(
        () => true,
        (error) => (console.log(`       ${String(error).slice(0, 300)}`), false),
      );
    const refused = [];
    chrome.on("Network.webSocketFrameError", (event) => refused.push(event));
    await chrome.cdp("Network.enable");
    await chrome.size(1280, 900, false);
    await chrome.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
    if (name === "silent")
      await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", {
        source: `const Real = WebSocket; window.__sockets = []; globalThis.WebSocket = class extends Real {
          constructor(url, p) { super(url, p); if (p === "vite-hmr") window.__sockets.push(this); }
          addEventListener(type, listener, o) {
            super.addEventListener(type, type === "message" ? (e) => { if (!this.dead && !window.__mute) listener(e); } : listener, o);
          }
        };`,
      });
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector('[data-v3-tab="canvas"]') && !document.getElementById("lala-boot")`, "the tabs");
    await sleep(500);
    await SCENES[name]({ server, chrome, check, write, came, refused });
  } catch (error) {
    failures.push(String(error));
    console.log(`  FAIL ${name}: ${error?.stack ?? error}`);
  } finally {
    if (failures.length > 0 && process.env.LOGS) {
      const logs = NodePath.join(server.temp, "logs");
      for (const file of NodeFS.existsSync(logs) ? NodeFS.readdirSync(logs) : [])
        console.log(NodeFS.readFileSync(NodePath.join(logs, file), "utf8").split("\n").filter((line) => /"(hmr\.|update\.|reload|error|page\.load"|focus)/.test(line)).map((line) => line.slice(0, 400)).join("\n"));
    }
    await chrome.close();
    server.stop();
  }
  return failures.length;
}

/** Bundles the packages once, as they lie there for the live lalala: only its first start ever does it. */
async function warm() {
  const server = await startServer(root);
  const chrome = await launchChrome();
  try {
    for (let i = 0; i < 2; i += 1) {
      if (i > 0) await server.restart();
      await chrome.navigate(`${server.url}?tab=canvas`);
      await chrome.until(has("probe"), "the canvas");
      await chrome.page(`Promise.all([import("/src/voice/voiceEngine.ts"), import("/src/voice/v3/CallRuntime.tsx")]).then(() => true)`);
      await sleep(1000);
    }
  } finally {
    await chrome.close();
    server.stop();
  }
}

const asked = process.argv.slice(2);
if (asked[0] === "--one") process.exit((await scene(asked[1])) ? 1 : 0);

// Each scene is a lalala and a browser of its own; three at a time keep the computer usable.
const names = asked.length > 0 ? asked : Object.keys(SCENES);
const deps = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-restart-deps-"));
let failed = 0;
process.env.LALALA_VITE_CACHE_DIR = NodePath.join(deps, "warm");
await warm();
const next = async () => {
  for (let name = names.shift(); name !== undefined; name = names.shift()) {
    const env = { ...process.env, LALALA_VITE_CACHE_DIR: NodePath.join(deps, name) };
    NodeFS.cpSync(NodePath.join(deps, "warm"), env.LALALA_VITE_CACHE_DIR, { recursive: true });
    const code = await new Promise((resolve) =>
      spawn(process.execPath, [import.meta.filename, "--one", name], { env, stdio: "inherit" }).on("exit", resolve),
    );
    if (code !== 0) failed += 1;
  }
};
await Promise.all([next(), next(), next()]);
NodeFS.rmSync(deps, { recursive: true, force: true });
console.log(failed ? `${failed} scenes failed` : "all ok");
process.exit(failed ? 1 : 0);
