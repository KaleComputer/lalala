// A device that holds card state the shared layout never got (saving failed, then a reload) still
// opens its canvas, and sends it. The speech code brings canvasStore.ts along (memoryTrail.ts), which
// reads the shared layout; cardState.ts comes only with the Canvas tab. It then took that layout on while
// loading and used its own send before it existed: the canvas stayed black, reload after reload
// (30 Dec). So this check opens the tab only once the layout has been read.
// Starts its own lalala (temp cards and layout, its own port) and a headless, muted Chrome.
// Run: node scripts/canvas/unsent-state.browser.mjs
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { beforeLoadSource } from "../v3/fixture.mjs";
import { launchChrome, sleep, startServer } from "../v3/lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};
const CARDS = `import { CanvasCard } from "./CanvasCard";
import { useCardState } from "./cardState";
function Note() {
  const [note] = useCardState("probe", "note", "nothing");
  return <p data-note="">{note}</p>;
}
export default function Cards() {
  return <CanvasCard id="probe" title="Probe" at={{ x: 12, y: 60, w: 320, h: 200 }}><Note /></CanvasCard>;
}
`;

const server = await startServer(root, { cards: CARDS });
const file = NodePath.join(server.temp, "state", "canvas.json");
NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
// The shared layout knows this card, but not its note.
const layout = { cards: { probe: { x: 12, y: 60, w: 320, h: 200, sized: true } }, canvases: {}, marks: {}, state: { probe: { tab: 1 } }, templates: {} };
NodeFS.writeFileSync(file, JSON.stringify({ ...layout, at: Date.now() }));
const chrome = await launchChrome();
try {
  await chrome.size(390, 844, true);
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("lalala:card:probe", JSON.stringify({ note: "kept here only" }));`,
  });
  const asked = [];
  let layoutRead = false;
  chrome.on("Network.requestWillBeSent", ({ request }) => asked.push(new URL(request.url).pathname));
  chrome.on("Network.responseReceived", ({ response }) => (layoutRead ||= new URL(response.url).pathname === "/__lalala/canvas"));
  await chrome.cdp("Network.enable");
  await chrome.navigate(server.url);
  await chrome.until(`!!document.querySelector('[data-v3-tab="canvas"]')`, "the tabs");
  // As the speech code does, once it loads behind the chat.
  await chrome.page(`import("/src/voice/memoryTrail.ts").then(() => true)`);
  for (let i = 0; i < 100 && !layoutRead; i += 1) await sleep(100);
  await sleep(300);
  check(layoutRead && !asked.some((path) => path.endsWith("/extras/cardState.ts")), "the page has read the shared layout, before cardState.ts is there");
  await chrome.page(`document.querySelector('[data-v3-tab="canvas"]').click()`);
  const shown = await chrome
    .until(`document.querySelector('[data-lalala-card="probe"] [data-note]')?.textContent === "kept here only"`, "the card", 15_000)
    .then(() => true, () => false);
  check(shown, "the canvas opens, and the card shows what only this device has");
  let saved;
  for (let i = 0; i < 80 && saved !== "kept here only"; i += 1) {
    await sleep(100);
    saved = JSON.parse(NodeFS.readFileSync(file, "utf8")).state?.probe?.note;
  }
  check(saved === "kept here only", "and it reaches the shared layout");
} finally {
  await chrome.close();
  server.stop();
}
console.log(failures.length ? `${failures.length} failed` : "all ok");
process.exit(failures.length ? 1 : 0);
