// Opening and closing a card's picture must never move the card. The Chat ship today card (21 Dec)
// stamped its pictures with `fresh()` while it rendered, so each open or close of a picture's zoom gave
// every picture a new URL, and with it a new React key: each picture was taken out and a new, empty one
// put in its place, which collapsed while it loaded and came back through the media LOD a size smaller
// each time (512 → 256 → 128 px), so the card's layout jumped on every open and every close. `fresh()` now stamps a URL once per hot update (src/voice/extras/images.ts).
//
// Starts its own lalala (temp cards and state, its own port) and a headless, muted Chrome; a card that
// calls `fresh()` in render, with pictures in boxes sized by their own pixels (the worst case), opens
// and closes a picture three times by mouse, then by touch at phone size, and expects every picture's
// URL, box and the card's height unchanged.
// Run: node scripts/canvas/zoom-jump.browser.mjs
import { spawn } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const root = NodePath.resolve(import.meta.dirname, "../..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Real path: macOS's temp folder is a symlink, and Vite serves the cards by their real path.
const temp = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-zoomjump-")));
const cards = NodePath.join(temp, "cards");
NodeFS.mkdirSync(NodePath.join(cards, "pics"), { recursive: true });

/** A plain RGB PNG of one colour. */
function png(width, height, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buffer) => {
    let c = 0xffffffff;
    for (const byte of buffer) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const COLORS = [[200, 80, 60], [60, 140, 200], [90, 170, 90], [200, 170, 60], [140, 90, 190], [70, 70, 70]];
COLORS.forEach((color, i) => NodeFS.writeFileSync(NodePath.join(cards, "pics", `p${i}.png`), png(1200, 800, color)));

NodeFS.writeFileSync(
  NodePath.join(cards, "Pictures.tsx"),
  `import { useRef, useState } from "react";
import { fresh } from "./images";
const URLS = import.meta.glob("./pics/*.png", { query: "?url", import: "default", eager: true }) as Record<string, string>;
export function Pictures() {
  const [open, setOpen] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <div data-test-pictures="" style={{ padding: 24, background: "#f8f8f5" }}>
      {Object.keys(URLS).sort().map((key) => {
        // Stamped while it renders and keyed by its URL, like the Chat ship today card did: a new stamp
        // was a new key, so React put a new, empty <img> in its place.
        const src = fresh(URLS[key]);
        return (
          <div key={src} style={{ display: "grid", gridTemplateColumns: "1fr 300px", gap: 18, padding: "18px 0" }}>
            <p style={{ margin: 0 }}>A decision beside its picture.</p>
            <div style={{ display: "flex", flexDirection: "column" }}>
              <button type="button" data-test-thumb={key} style={{ padding: 0, alignSelf: "start", overflow: "hidden" }}
                onClick={() => { setOpen(src); dialog.current?.showModal(); }}>
                <img src={src} alt="" loading="lazy" style={{ display: "block", width: "100%", height: "auto" }} />
              </button>
            </div>
          </div>
        );
      })}
      <dialog ref={dialog} data-test-zoom="" onClose={() => setOpen(null)}
        style={{ width: "100vw", height: "100vh", maxWidth: "100vw", maxHeight: "100vh", margin: 0, padding: 16, border: 0, background: "transparent" }}
        onClick={(event) => event.target === event.currentTarget && dialog.current?.close()}>
        {open ? <img data-lalala-zoom-img="" src={open} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : null}
      </dialog>
    </div>
  );
}
`,
);
NodeFS.writeFileSync(
  NodePath.join(cards, "index.tsx"),
  `import { CanvasCard } from "./CanvasCard";
import { Pictures } from "./Pictures";
export default function Cards() {
  return (
    <CanvasCard id="pictures" title="Pictures" exact at={{ x: 0, y: 0, w: 1000, h: 1400 }}>
      <Pictures />
    </CanvasCard>
  );
}
`,
);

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
await new Promise((resolve, reject) => {
  server.stdout.on("data", (chunk) => String(chunk).includes("lalala on") && resolve());
  server.on("exit", () => reject(new Error("lalala didn't start")));
});

async function run(device) {
  const profile = NodeFS.mkdtempSync(NodePath.join(temp, "profile-"));
  const debugPort = 9300 + Math.floor(Math.random() * 600);
  const chrome = spawn(CHROME, ["--headless=new", "--mute-audio", `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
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
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      pending.get(message.id)?.(message);
    };
    const cdp = (method, params = {}) =>
      new Promise((resolve) => {
        id += 1;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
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
      throw new Error(`${device}: ${what} never came`);
    };
    const press = async ({ x, y }) => {
      if (device === "phone") {
        await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else {
        await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
        await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      }
    };
    const view = device === "phone" ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true } : { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false };
    await cdp("Emulation.setDeviceMetricsOverride", view);
    if (device === "phone") await cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/?tab=canvas` });
    const card = `document.querySelector('[data-lalala-card="pictures"]')`;
    await until(`!!${card}?.querySelector("[data-test-thumb] img")`, "the card");
    const store = `import("/src/voice/extras/canvasStore.ts")`;
    // Zoomed out enough that the media LOD serves smaller copies (the step that made it compound).
    const z = device === "phone" ? 0.35 : 0.6;
    await page(`${store}.then((s) => s.setCamera({ x: 40, y: 20, z: ${z} }))`);
    await until(`[...${card}.querySelectorAll("[data-test-thumb] img")].every((i) => i.complete && i.naturalWidth > 16 || i.getBoundingClientRect().top > innerHeight)`, "the pictures");
    await sleep(1_000);
    const layout = () =>
      page(`JSON.stringify({
        height: ${card}.querySelector("[data-lalala-card-body]").scrollHeight,
        pictures: [...${card}.querySelectorAll("[data-test-thumb]")].map((b) => {
          const r = b.getBoundingClientRect();
          return b.dataset.testThumb + " " + Math.round(r.y) + " " + Math.round(r.width) + "x" + Math.round(r.height) + " " + b.querySelector("img").dataset.lalalaLod;
        }),
      })`);
    // The same <img> elements throughout: none taken out and put back.
    await page(`window.__pictures = [...${card}.querySelectorAll("[data-test-thumb] img")]`);
    const same = `[...${card}.querySelectorAll("[data-test-thumb] img")].every((img, i) => img === window.__pictures[i])`;
    const before = await layout();
    const failures = [];
    for (let round = 1; round <= 3; round += 1) {
      const at = JSON.parse(await page(`JSON.stringify((() => { const r = ${card}.querySelector("[data-test-thumb]").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })())`));
      await press(at);
      await until(`document.querySelector("[data-test-zoom]").open`, "the open picture");
      await sleep(700);
      const opened = await layout();
      if (!(await page(same))) failures.push(`${device}: opening picture ${round} put new <img> elements in the card`);
      if (opened !== before) failures.push(`${device}: the card moved when picture ${round} opened\n  before ${before}\n  open   ${opened}`);
      await press({ x: 4, y: view.height / 2 });
      await until(`!document.querySelector("[data-test-zoom]").open`, "the closed picture");
      await sleep(700);
      const closed = await layout();
      if (closed !== before) failures.push(`${device}: the card moved when picture ${round} closed\n  before ${before}\n  closed ${closed}`);
      if (failures.length > 0) break;
    }
    ws.close();
    return failures;
  } finally {
    chrome.kill();
    await sleep(300);
  }
}

let failures = [];
try {
  failures = [...(await run("desktop")), ...(await run("phone"))];
} finally {
  server.kill();
  await sleep(300);
  NodeFS.rmSync(temp, { recursive: true, force: true });
}
if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log("ok: opening and closing a card's picture three times never moves the card or reloads its pictures (mouse, desktop; touch, phone)");
