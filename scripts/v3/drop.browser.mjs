// lalala v3: a picture dropped on the chat shows at once (Tim, 9 Dec: "it takes up to 2 s until the
// image actually drops after i already let it go"). Drops a ~5 MB retina screenshot (3024×1964 PNG,
// made here) and times drop → its tile painted, and drop → ready to send (made small in the
// background). While it is being made small the send waits; then it sends the small one.
// Starts its own lalala (temp state, its own port) and a headless, muted Chrome.
// Run: node scripts/v3/drop.browser.mjs   (LALALA_DROP_IMAGE=<png> to drop your own picture)
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

/** A screenshot-like PNG: a gradient with checks, noisy in its top third (about 5 MB). */
function screenshot(file) {
  const W = 3024;
  const H = 1964;
  const raw = Buffer.alloc((W * 3 + 1) * H);
  let seed = 1;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 16) & 7;
  for (let y = 0; y < H; y += 1) {
    const row = y * (W * 3 + 1);
    for (let x = 0; x < W; x += 1) {
      const v = (((x * 255) / W + (y * 255) / H + (((x / 40) | 0) + ((y / 40) | 0)) % 2 * 40) / 2) & 255;
      for (let c = 0; c < 3; c += 1) raw[row + 1 + x * 3 + c] = y < H * 0.37 ? (v + rand()) & 255 : v;
    }
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(NodeZlib.crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(W, 0);
  header.writeUInt32BE(H, 4);
  header.set([8, 2, 0, 0, 0], 8);
  NodeFS.writeFileSync(
    file,
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", NodeZlib.deflateSync(raw, { level: 9 })),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-v3-drop-"));
const picture = process.env.LALALA_DROP_IMAGE ?? NodePath.join(tmp, "Screenshot 2026-12-09 at 21.40.12.png");
if (!process.env.LALALA_DROP_IMAGE) screenshot(picture);
const size = NodeFS.statSync(picture).size;

const server = await startServer(root);
const chrome = await launchChrome();
const exceptions = [];
chrome.on("Runtime.exceptionThrown", (params) =>
  exceptions.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text),
);

const HARNESS = `globalThis.__testHarness = {
  send: async (input) => { globalThis.__sent = [...(globalThis.__sent ?? []), input]; },
};`;

// Drops the picture (held by a probe input) on the chat and times it in the page.
const DROP = `new Promise((resolve) => {
  const file = document.getElementById("drop-probe").files[0];
  const transfer = new DataTransfer();
  transfer.items.add(file);
  const chat = document.querySelector("[data-v3-chat]");
  const tile = () => document.querySelector("[data-v3-attachment='image'] img");
  // Ready: the picture made small for the send (the tile stops saying it is being prepared).
  const send = () => document.querySelector("[data-v3-attachment='image']:not([data-preparing])");
  const out = {};
  const t0 = performance.now();
  chat.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  out.handler = performance.now() - t0;
  const poll = () => {
    const now = performance.now() - t0;
    if (out.tile === undefined && tile()) {
      out.tile = now;
      // Seen: the picture itself decoded and drawn in the tile (not only its empty box).
      const img = tile();
      const seen = () => requestAnimationFrame(() => (out.seen = performance.now() - t0));
      if (img.complete && img.naturalWidth > 0) seen();
      else img.addEventListener("load", seen, { once: true });
      // Painted: the frame after the one that drew it.
      requestAnimationFrame(() => requestAnimationFrame(() => (out.painted = performance.now() - t0)));
    }
    if (out.ready === undefined && send()) out.ready = now;
    if (out.painted !== undefined && out.seen !== undefined && out.ready !== undefined) return resolve(out);
    if (now > 20000) return resolve(out);
    requestAnimationFrame(poll);
  };
  poll();
})`;

try {
  await chrome.size(1440, 900, false);
  await chrome.cdp("Network.enable");
  await chrome.cdp("Network.setBlockedURLs", { urls: ["*/__lalala/t3/events*"] });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: HARNESS });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
  // Each page starts with an empty draft (no words or picture left from the run before).
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.removeItem("lalala:v3:draft:text"); indexedDB.deleteDatabase("lalala-v3-draft"); } catch {}`,
  });
  // LALALA_DROP_CPU=4: a slower or busier computer (Chrome's CPU throttling).
  const slow = Number(process.env.LALALA_DROP_CPU ?? 1);
  if (slow > 1) await chrome.cdp("Emulation.setCPUThrottlingRate", { rate: slow });
  console.log(`dropping a ${(size / 1024 / 1024).toFixed(2)} MB picture`);
  const runs = [];
  for (let run = 0; run < 3; run += 1) {
    // A fresh page each time: the first drop also loads the picture code, as for Tim.
    await chrome.navigate(server.url);
    await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
    await chrome.page(seedSource({ turns: 6 }));
    await chrome.page(`(() => { const i = document.createElement("input"); i.type = "file"; i.id = "drop-probe"; i.hidden = true; document.body.append(i); return true; })()`);
    const { root: doc } = await chrome.cdp("DOM.getDocument", { depth: 1 });
    const { nodeId } = await chrome.cdp("DOM.querySelector", { nodeId: doc.nodeId, selector: "#drop-probe" });
    await chrome.cdp("DOM.setFileInputFiles", { nodeId, files: [picture] });
    await sleep(300);
    const timing = await chrome.page(DROP);
    runs.push(timing);
    console.log(
      `  run ${run + 1}: drop handler ${timing.handler.toFixed(1)} ms, tile ${timing.tile?.toFixed(0)} ms, painted ${timing.painted?.toFixed(0)} ms, picture seen ${timing.seen?.toFixed(0)} ms, ready to send ${timing.ready?.toFixed(0)} ms`,
    );
    if (run === runs.length - 1 && run === 2) {
      await chrome.click("[data-v3-composer] button[data-ready]");
      await sleep(400);
      const sent = await chrome.page(
        `(() => { const s = (globalThis.__sent ?? []).at(-1); const a = s?.message?.attachments ?? []; return { n: a.length, sizes: a.map((x) => x.sizeBytes ?? (x.dataUrl ? Math.round(x.dataUrl.length * 0.75) : null)), names: a.map((x) => x.name) }; })()`,
      );
      check(sent.n === 1, `the send carries the picture (${JSON.stringify(sent)})`);
      check(sent.sizes.every((s) => typeof s === "number" && s < size), `the picture sent is the one made small (${sent.sizes} < ${size} bytes)`);
    }
  }
  const worst = Math.max(...runs.map((r) => r.painted ?? Infinity));
  const budget = 150 * slow;
  check(worst < budget, `the dropped picture's tile is painted within ${budget} ms of the drop (worst ${worst.toFixed(0)} ms)`);
  check(runs.every((r) => r.handler < 30), `the drop handler itself returns at once (${runs.map((r) => r.handler.toFixed(1)).join(", ")} ms)`);
  check(exceptions.length === 0, `no page errors (${exceptions.slice(0, 2).join(" | ")})`);
} finally {
  await chrome.close();
  server.stop();
  NodeFS.rmSync(tmp, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nall good");
