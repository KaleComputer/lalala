// Shared pieces of the v3 browser checks: a lalala of its own (temp cards, layout, settings, logs and
// state, its own port, never the live one) and a headless, muted Chrome driven over CDP.
import { spawn, spawnSync } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const CHROME =
  process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A port nobody listens on (the live lalala's 5780 is never picked). */
export async function freePort(from = 5800) {
  for (let port = from + Math.floor(Math.random() * 150); port < from + 600; port += 1) {
    if (port === 5780) continue;
    const ok = await new Promise((resolve) => {
      const probe = NodeNet.createServer();
      probe.once("error", () => resolve(false));
      probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
    });
    if (ok) return port;
  }
  throw new Error("no free port");
}

/** One test card, so the Canvas tab has something to draw and to free again. */
const CARD = `import { CanvasCard } from "./CanvasCard";
export default function Cards() {
  return (
    <CanvasCard id="probe" title="Probe" at={{ x: 12, y: 12, w: 320, h: 200 }}>
      <p>probe card</p>
    </CanvasCard>
  );
}
`;

/**
 * Starts `node server.mjs` from `root` with everything it keeps in a temp folder. No T3 session
 * there, so nothing reaches a real T3 Code or brain thread.
 */
export async function startServer(root, { cards = CARD, env: extra = {} } = {}) {
  const temp = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-v3-")));
  const cardsDir = NodePath.join(temp, "cards");
  NodeFS.mkdirSync(cardsDir);
  if (cards) NodeFS.writeFileSync(NodePath.join(cardsDir, "index.tsx"), cards);
  const port = await freePort();
  const env = {
    ...process.env,
    LALALA_PORT: String(port),
    LALALA_CARDS_DIR: cardsDir,
    LALALA_STATE_DIR: NodePath.join(temp, "state"),
    LALALA_CANVAS_FILE: NodePath.join(temp, "state", "canvas.json"),
    LALALA_SETTINGS_FILE: NodePath.join(temp, "state", "settings.json"),
    LALALA_LOG_DIR: NodePath.join(temp, "logs"),
    // The speech service of the live lalala is never asked from here.
    LALALA_LOCAL_PORT: String(port + 1),
    LALALA_THREAD_ID: "",
    LALALA_T3_ORIGIN: "http://127.0.0.1:9",
    ...extra,
  };
  let server;
  const start = async () => {
    const mine = spawn(process.execPath, ["server.mjs"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    server = mine;
    let output = "";
    mine.stdout.on("data", (chunk) => (output += chunk));
    mine.stderr.on("data", (chunk) => (output += chunk));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`lalala didn't start:\n${output}`)), 60_000);
      mine.stdout.on("data", (chunk) => {
        if (String(chunk).includes("lalala on")) {
          clearTimeout(timer);
          resolve();
        }
      });
      mine.on("exit", () => reject(new Error(`lalala exited:\n${output}`)));
    });
  };
  await start();
  return {
    port,
    url: `http://127.0.0.1:${port}/`,
    temp,
    /** Stops the server as a restart of the live one does, runs `meanwhile`, and starts it again on the same port. */
    restart: async (meanwhile = () => {}) => {
      const gone = new Promise((resolve) => server.once("exit", resolve));
      server.kill("SIGKILL");
      await gone;
      await meanwhile();
      await start();
    },
    stop: () => {
      server.kill();
      // Its own speech service, if a check picked "on the computer": ~2 GB that would stay loaded.
      // A speech service passed in (the shared one, for a transcript) is someone else's: never stopped.
      if (!extra.LALALA_LOCAL_PORT) spawnSync("bash", [NodePath.join(root, "scripts/speech.sh"), "stop"], { env, stdio: "ignore", timeout: 8_000 });
      NodeFS.rmSync(temp, { recursive: true, force: true });
    },
  };
}

/**
 * A headless, muted Chrome and a CDP session on its page. `args`: more flags (a fake microphone for
 * the call checks: --use-fake-ui-for-media-stream --use-fake-device-for-media-stream).
 */
export async function launchChrome({ args = [] } = {}) {
  const profile = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-v3-chrome-"));
  const debugPort = await freePort(9300);
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--mute-audio",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${debugPort}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--enable-precise-memory-info",
      "--js-flags=--expose-gc",
      ...args,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let target;
  for (let i = 0; i < 75 && !target; i += 1) {
    await sleep(200);
    try {
      target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((t) => t.type === "page");
    } catch {}
  }
  if (!target) throw new Error("Chrome didn't start");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => (ws.onopen = resolve));
  let id = 0;
  const pending = new Map();
  const handlers = new Map();
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id !== undefined) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    } else for (const handler of handlers.get(message.method) ?? []) handler(message.params);
  };
  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, (message) => (message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const on = (method, handler) => handlers.set(method, [...(handlers.get(method) ?? []), handler]);
  const page = async (expression) => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${expression.slice(0, 120)}: ${JSON.stringify(r.exceptionDetails).slice(0, 600)}`);
    return r.result?.value;
  };
  const until = async (expression, what, ms = 30_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await page(expression).catch(() => false)) return;
      await sleep(100);
    }
    const seen = await page(`JSON.stringify({ url: location.href, boot: document.getElementById("lala-boot")?.className ?? null, typeable: window.__typeableAt ?? null, text: document.body?.innerText.slice(0, 200) })`).catch((e) => String(e));
    throw new Error(`${what} never came: ${seen}`);
  };
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  return {
    cdp,
    on,
    page,
    until,
    async size(width, height, mobile) {
      await cdp("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: mobile ? 3 : 1,
        mobile,
      });
      await cdp("Emulation.setTouchEmulationEnabled", { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 });
    },
    async navigate(url) {
      const loaded = new Promise((resolve) => on("Page.loadEventFired", resolve));
      await cdp("Page.navigate", { url });
      await Promise.race([loaded, sleep(30_000)]);
    },
    async click(selector) {
      const box = await page(
        `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
      );
      if (!box) throw new Error(`nothing to click at ${selector}`);
      await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 });
      await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 });
    },
    /**
     * A long press as a phone ends it: headless Chrome has none of its own (a hold is a slow tap there,
     * with a click), a phone takes the touch over (touchcancel, no click), and Android's comes with a
     * context menu. Returns whether the page kept that one for itself (preventDefault).
     */
    async longPress(x, y, ms = 900) {
      await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await sleep(ms);
      const taken = await page(
        `!document.elementFromPoint(${x}, ${y}).dispatchEvent(new PointerEvent("contextmenu", { bubbles: true, cancelable: true, pointerType: "touch", clientX: ${x}, clientY: ${y} }))`,
      );
      await cdp("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      await sleep(250);
      return taken;
    },
    async screenshot(file) {
      const { data } = await cdp("Page.captureScreenshot", { format: "png" });
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      NodeFS.writeFileSync(file, Buffer.from(data, "base64"));
    },
    async close() {
      ws.close();
      chrome.kill();
      await sleep(300);
      NodeFS.rmSync(profile, { recursive: true, force: true });
    },
  };
}

/** Modules that belong to the Canvas, Agents, Settings or a call, never to Chat's first load. */
export const NOT_ON_CHAT = [
  /\/src\/voice\/CanvasPage\.tsx/,
  /\/src\/voice\/CanvasSwitcher\.tsx/,
  /\/src\/voice\/VoiceExtrasSlot\.tsx/,
  /\/src\/voice\/VoiceSettings\.tsx/,
  /\/src\/voice\/VoiceBar\.tsx/,
  /\/src\/voice\/VoiceRoom\.tsx/,
  // Presence's code and styles (its fonts folder also holds v3's own fonts).
  /\/src\/voice\/presence\/[^/]+\.(js|css)/,
  /\/src\/voice\/voiceEngine\.ts/,
  /\/src\/voice\/brainCards\.ts/,
  /\/src\/voice\/templates\/registry\.ts/,
  /\/src\/voice\/v3\/(AgentsTab|CallRuntime)\.tsx/,
  /\/src\/voice\/speech\.ts/,
  /\/src\/voice\/realtimeStt\.ts/,
  /\/src\/voice\/player\.ts/,
  /\/src\/voice\/browserSpeech\//,
  /\/src\/voice\/v3\/call\//,
  /\/src\/voice\/v3\/(AgentsTab|CanvasTab|SettingsSheet)\.tsx/,
  /\/src\/voice\/v3\/(fleets|factories)\.ts/,
  /\/src\/voice\/extras\/(CanvasSurface|CanvasCard|VoiceExtras|AppExtras|CanvasMap)\.tsx/,
];

/** The v3 CSS's forbidden effects (look.md): no blur, no backdrop filter, no shadows of any kind. */
export const FORBIDDEN_CSS = /blur\(|backdrop-filter|box-shadow|text-shadow|drop-shadow/;

export function forbiddenCss(root) {
  const dir = NodePath.join(root, "src/voice/v3");
  const hits = [];
  if (!NodeFS.existsSync(dir)) return hits;
  const walk = (at) => {
    for (const entry of NodeFS.readdirSync(at, { withFileTypes: true })) {
      const full = NodePath.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".css")) {
        NodeFS.readFileSync(full, "utf8")
          .split("\n")
          .forEach((line, index) => {
            if (FORBIDDEN_CSS.test(line)) hits.push(`${NodePath.relative(root, full)}:${index + 1}: ${line.trim()}`);
          });
      }
    }
  };
  walk(dir);
  return hits;
}
