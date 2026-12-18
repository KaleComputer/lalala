// Resizing a card must never flash: not the card, not the canvas behind it. A big light card (the
// "Since we talked" card, 18 Dec) reflowed and redrew all of itself on every pointer move; on a Mac
// whose GPU the speech models already hold, Chrome ran out of tile memory and every other frame
// showed the card's pixels missing, so it flashed between white and the dark canvas the whole drag.
// The card's content now keeps its layout until the release (src/voice/extras/resizeFreeze.ts).
//
// Starts its own lalala (temp cards and state, its own port) and a headless, muted Chrome on the real
// GPU with a small tile budget (GPU_MB, 96 by default: what the speech models leave), drags the card's
// corner out and back in, and reads every composited frame (screencast): the card's inside stays
// light, the canvas around it stays dark, the card is never remounted, and the content reflows once
// on release. Before the fix about half the frames came out up to 98% dark.
// Run: node scripts/canvas/resize-flash.browser.mjs   (DEBUG=<folder> keeps the flashing frames)
import { spawn } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const root = NodePath.resolve(import.meta.dirname, "../..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const VIEW = { w: 1728, h: 1080 };
const ZOOM = 0.46;
const CARD = { x: 0, y: 0, w: 1500, h: 1400 };
const AT = { x: 300, y: 120 }; // where the card's top left sits on screen (surface px)
const temp = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-resize-")));
const cards = NodePath.join(temp, "cards");
NodeFS.mkdirSync(cards);
// A "page" card like Since we talked: a light sheet filling the card, a scrolling list of rows that
// reflow with the card's width.
NodeFS.writeFileSync(
  NodePath.join(cards, "Sheet.tsx"),
  `const rows = Array.from({ length: 60 }, (_, i) => i);
export function Sheet() {
  return (
    <div data-test-sheet="" style={{ boxSizing: "border-box", display: "flex", flexDirection: "column", width: "100%", height: "100%", padding: "36px 40px 20px", background: "#f8f8f5", color: "#152126", font: "19px/1.38 Arial, sans-serif" }}>
      <h2 style={{ margin: 0, fontSize: 44 }}>Since we talked</h2>
      <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        {rows.map((i) => (
          <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 2.4fr)", gap: 12, padding: "12px 0", borderTop: "1px solid #d3dad6" }}>
            <b>Change {i}: what moved since we talked, and who it came from</b>
            <span>→</span>
            <span>Before, it did one thing; now it does another, checked against the tickets and the pull requests, with every name and place it came from spelled out.</span>
          </div>
        ))}
      </div>
    </div>
  );
}
`,
);
NodeFS.writeFileSync(
  NodePath.join(cards, "index.tsx"),
  `import { CanvasCard } from "./CanvasCard";
import { Sheet } from "./Sheet";
export default function Cards() {
  return (
    <CanvasCard id="sheet" title="Since we talked" exact at={{ x: ${CARD.x}, y: ${CARD.y}, w: ${CARD.w}, h: ${CARD.h} }}>
      <Sheet />
    </CanvasCard>
  );
}
`,
);

/** 8-bit RGB(A) PNG, not interlaced (what Chrome's screencast sends): { width, height, at(x, y) }. */
function decodePng(buffer) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    if (type === "IHDR") {
      width = buffer.readUInt32BE(offset + 8);
      height = buffer.readUInt32BE(offset + 12);
      channels = buffer[offset + 17] === 6 ? 4 : 3;
    }
    if (type === "IDAT") data.push(buffer.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = NodeZlib.inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const from = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      let v = raw[from + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[y * stride + x] = v & 255;
    }
  }
  const at = (x, y) => {
    const i = (Math.floor(y) * width + Math.floor(x)) * channels;
    return pixels[i] + pixels[i + 1] + pixels[i + 2];
  };
  return { width, height, at };
}

/** Share (0–100) of a screen box's pixels that are dark (`dark`) or light, in a frame. */
function share(frame, box, dark) {
  const sx = frame.width / VIEW.w;
  const sy = frame.height / VIEW.h;
  let hits = 0;
  let all = 0;
  for (let y = box.y0 * sy; y < box.y1 * sy; y += 1) {
    for (let x = box.x0 * sx; x < box.x1 * sx; x += 1) {
      const sum = frame.at(x, y);
      all += 1;
      if (dark ? sum < 150 : sum > 600) hits += 1;
    }
  }
  return Math.round((hits / Math.max(1, all)) * 100);
}

async function withServer(body) {
  const state = NodePath.join(temp, "state");
  const port = 5800 + Math.floor(Math.random() * 190);
  const server = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      LALALA_PORT: String(port),
      LALALA_CARDS_DIR: cards,
      LALALA_STATE_DIR: state,
      LALALA_CANVAS_FILE: NodePath.join(state, "canvas.json"),
      LALALA_SETTINGS_FILE: NodePath.join(state, "settings.json"),
      LALALA_LOG_DIR: NodePath.join(state, "logs"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await new Promise((resolve, reject) => {
      server.stdout.on("data", (chunk) => String(chunk).includes("lalala on") && resolve());
      server.on("exit", () => reject(new Error("lalala didn't start")));
    });
    return await body(port);
  } finally {
    server.kill();
  }
}

async function run(port) {
  const profile = NodeFS.mkdtempSync(NodePath.join(temp, "profile-"));
  const debugPort = 9300 + Math.floor(Math.random() * 600);
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--mute-audio",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${debugPort}`,
      "--no-first-run",
      // The real GPU, with the tile budget a busy one leaves (the flash needs both).
      "--enable-gpu",
      "--use-angle=metal",
      "--enable-gpu-rasterization",
      "--ignore-gpu-blocklist",
      `--force-gpu-mem-available-mb=${process.env.GPU_MB ?? 96}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  try {
    let target;
    for (let i = 0; i < 50 && !target; i += 1) {
      await sleep(200);
      try {
        target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((t) => t.type === "page");
      } catch {}
    }
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve) => (ws.onopen = resolve));
    let id = 0;
    const pending = new Map();
    const frames = [];
    let phase = "before";
    const cdp = (method, params = {}) =>
      new Promise((resolve) => {
        id += 1;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      pending.get(message.id)?.(message);
      if (message.method === "Page.screencastFrame") {
        frames.push({ phase, data: message.params.data });
        cdp("Page.screencastFrameAck", { sessionId: message.params.sessionId });
      }
    };
    const page = async (expression) => {
      const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
      return r.result?.result?.value;
    };
    const until = async (expression, what) => {
      for (let i = 0; i < 150; i += 1) {
        if (await page(expression)) return;
        await sleep(200);
      }
      throw new Error(`${what} never came`);
    };
    const mouse = (type, x, y, buttons = 0) =>
      cdp("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: type === "mouseMoved" && buttons === 0 ? "none" : "left",
        buttons,
        clickCount: type === "mouseMoved" ? 0 : 1,
      });

    await cdp("Emulation.setDeviceMetricsOverride", { width: VIEW.w, height: VIEW.h, deviceScaleFactor: 2, mobile: false });
    await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/?tab=canvas&look=neon` });
    const store = `import("/src/voice/extras/canvasStore.ts")`;
    const section = `document.querySelector('[data-lalala-card="sheet"]')`;
    await until(`!!${section}?.querySelector("[data-test-sheet]")`, "the card");
    await page(`${store}.then((s) => {
      s.setCard("sheet", { ...${JSON.stringify(CARD)}, sized: true });
      s.setCamera({ x: ${AT.x}, y: ${AT.y}, z: ${ZOOM} });
    })`);
    await sleep(1500);
    const surface = JSON.parse(await page(`JSON.stringify(document.querySelector("[data-lalala-surface]").getBoundingClientRect())`));
    const start = JSON.parse(await page(`JSON.stringify(${section}.getBoundingClientRect())`));
    await page(`window.__sheetSection = ${section}`);

    // Select it (a tap on its header shows the corner), then drag the corner out and back in past
    // where it started.
    await mouse("mousePressed", start.x + 200, start.y + 8, 1);
    await mouse("mouseReleased", start.x + 200, start.y + 8);
    await sleep(300);
    const grip = JSON.parse(await page(`JSON.stringify(${section}.querySelector(":scope > [data-lalala-card-resize]").getBoundingClientRect())`));
    let x = grip.x + grip.width / 2;
    let y = grip.y + grip.height / 2;
    const OUT = { steps: 30, dx: 20, dy: 6 };
    const IN = { steps: 45, dx: -20, dy: -6 };
    await cdp("Page.startScreencast", { format: "png", maxWidth: VIEW.w / 4, maxHeight: VIEW.h / 4, everyNthFrame: 1 });
    await sleep(400);
    await mouse("mouseMoved", x, y);
    await mouse("mousePressed", x, y, 1);
    phase = "drag";
    let grownTo = null;
    let grownShot = null;
    for (const leg of [OUT, IN]) {
      for (let i = 0; i < leg.steps; i += 1) {
        x += leg.dx;
        y += leg.dy;
        await mouse("mouseMoved", x, y, 1);
        await sleep(16);
      }
      if (leg === OUT) {
        await sleep(200);
        grownTo = JSON.parse(await page(`JSON.stringify(${section}.getBoundingClientRect())`));
        const shot = await cdp("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: VIEW.w, height: VIEW.h, scale: 0.25 } });
        grownShot = decodePng(Buffer.from(shot.result.data, "base64"));
      }
    }
    phase = "released";
    await mouse("mouseReleased", x, y);
    await sleep(800);
    await cdp("Page.stopScreencast");
    const end = JSON.parse(await page(`JSON.stringify(${section}.getBoundingClientRect())`));

    const failures = [];
    const sameSection = await page(`window.__sheetSection === ${section}`);
    if (!sameSection) failures.push("the card was remounted while it was resized");
    const leftoverAttr = await page(`${section}.hasAttribute("data-lalala-card-resizing")`);
    if (leftoverAttr) failures.push("the card still says it is being resized after the release");
    // After the release the content fills the card again: it reflowed once.
    const fit = JSON.parse(await page(`JSON.stringify({ body: ${section}.querySelector("[data-lalala-card-body]").getBoundingClientRect(), sheet: ${section}.querySelector("[data-test-sheet]").getBoundingClientRect(), card: ${section}.getBoundingClientRect() })`));
    if (Math.abs(fit.body.right - fit.card.right) > 4 || Math.abs(fit.body.bottom - fit.card.bottom) > 4)
      failures.push(`the card's body didn't follow the card after the release (body ${Math.round(fit.body.width)}×${Math.round(fit.body.height)}, card ${Math.round(fit.card.width)}×${Math.round(fit.card.height)})`);
    if (fit.sheet.width < fit.body.width * 0.9)
      failures.push(`the content didn't reflow to the card's new width after the release (${Math.round(fit.sheet.width)} of ${Math.round(fit.body.width)} px)`);
    if (Math.abs(end.width - start.width) < 50) failures.push("the drag didn't resize the card");

    // Inside: the box the card covered at every moment (it ends smaller than it started).
    const inside = { x0: start.x + 30, x1: end.right - 30, y0: start.y + 80, y1: end.bottom - 30 };
    // Outside: canvas left of the card, clear of the page's own controls.
    const outside = { x0: surface.x + 40, x1: start.x - 40, y0: start.y + 80, y1: start.y + 400 };
    const dragFrames = frames.filter((f) => f.phase !== "before").map((f) => ({ ...f, png: decodePng(Buffer.from(f.data, "base64")) }));
    if (dragFrames.length < 20) failures.push(`only ${dragFrames.length} frames came while dragging`);
    const insideDark = dragFrames.map((f) => share(f.png, inside, true));
    if (process.env.DEBUG) {
      console.log(dragFrames.map((f, i) => `${f.phase[0]}${insideDark[i]}`).join(" "));
      dragFrames.forEach((f, i) => insideDark[i] > 2 && NodeFS.writeFileSync(NodePath.join(process.env.DEBUG, `frame-${i}-${insideDark[i]}.png`), Buffer.from(f.data, "base64")));
    }
    const outsideLight = dragFrames.map((f) => share(f.png, outside, false));
    const flashes = insideDark.filter((v) => v > 2).length;
    if (flashes > 0)
      failures.push(`the card flashed dark in ${flashes} of ${dragFrames.length} frames while resized (dark % inside: ${insideDark.join(" ")})`);
    const bright = outsideLight.filter((v) => v > 0).length;
    if (bright > 0) failures.push(`the canvas around the card flashed light in ${bright} frames (${outsideLight.join(" ")})`);
    // At its widest, the strip the frame uncovered is the content's own light, not the dark canvas.
    const strip = { x0: start.right + 20, x1: grownTo.right - 20, y0: start.y + 80, y1: start.bottom - 30 };
    const grown = grownShot ? share(grownShot, strip, false) : 0;
    if (grown < 90) failures.push(`the strip a growing card uncovers wasn't the content's light (${grown}% light)`);
    // Shrunk past where it started: nothing of the content shows outside the card's frame.
    const past = { x0: end.right + 20, x1: start.right - 20, y0: start.y + 80, y1: end.bottom - 30 };
    const last = dragFrames.filter((f) => f.phase === "drag").at(-1);
    if (last && share(last.png, past, false) > 0) failures.push("the content showed past the frame of a shrinking card");
    ws.close();
    return { failures, frames: dragFrames.length };
  } finally {
    chrome.kill();
    await sleep(300);
  }
}

let result = { failures: [], frames: 0 };
try {
  result = await withServer(run);
} finally {
  NodeFS.rmSync(temp, { recursive: true, force: true });
}
if (result.failures.length > 0) {
  console.error(result.failures.join("\n"));
  process.exit(1);
}
console.log(`ok: resizing a big light card never flashes it or the canvas (${result.frames} frames), and its content reflows on release`);
