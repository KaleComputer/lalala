// A call whose voice doesn't load says so on the screen, at once and through every retry, and stops saying
// it once the voice is there (31 Dec: two calls in silence on the iPhone, "VOICE LOADING" all along).
// The voice's worker is a stand-in: it runs out of memory until the check lets it load.
// Its own lalala (temp state, its own port, no T3) and a headless, muted Chrome.
// Run: node scripts/phone-memory/novoice.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "../v3/fixture.mjs";
import { launchChrome, sleep, startServer } from "../v3/lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};
const server = await startServer(root);
const chrome = await launchChrome({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const { page, until, cdp } = chrome;
let loads = 0;
let works = false;
const js = (source) => Buffer.from(source).toString("base64");
const OUT = "Error: no available backend found. ERR: [wasm] RangeError: Out of memory";
const note = () => page(`document.querySelector("[data-v3-incall] [data-lalala-note]")?.innerText.replace(/\\s+/g, " ") ?? ""`);
try {
  await chrome.size(393, 852, true);
  await cdp("Fetch.enable", { patterns: [{ urlPattern: "*kaleVoice.worker*" }] });
  chrome.on("Fetch.requestPaused", (request) => {
    loads += 1;
    const body = works
      ? `onmessage = (e) => { if (e.data.type === "load") postMessage({ type: "ready" }); };`
      : `onmessage = (e) => { if (e.data.type === "load") setTimeout(() => postMessage({ type: "failed", message: ${JSON.stringify(OUT)} }), 200); };`;
    void cdp("Fetch.fulfillRequest", {
      requestId: request.requestId,
      responseCode: 200,
      responseHeaders: [
        { name: "content-type", value: "text/javascript" },
        { name: "Cross-Origin-Embedder-Policy", value: "require-corp" },
        { name: "cache-control", value: "no-store" },
      ],
      body: js(body),
    });
  });
  await cdp("Network.enable");
  await cdp("Network.setBlockedURLs", { urls: ["*/__lalala/t3/events*"] });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
  await chrome.navigate(server.url);
  await until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
  await page(seedSource({ turns: 2 }));
  await chrome.click("[data-v3-call]");
  await until(`!!document.querySelector("[data-v3-incall]")`, "the call", 20_000);
  await until(`/no voice/i.test(document.querySelector("[data-v3-incall] [data-lalala-note]")?.innerText ?? "")`, "the note", 20_000);
  check(/No voice\s*Close lalala fully and reopen it/i.test(await note()), `it says what is wrong and what to do (${await note()})`);
  await chrome.screenshot(NodePath.join(SHOTS, "no-voice.png"));
  const seen = [];
  const before = loads;
  for (let i = 0; i < 50; i += 1) {
    seen.push(await note());
    await sleep(200);
  }
  check(loads > before, `it goes on trying (${loads} loads)`);
  check(seen.every((text) => /no voice/i.test(text)), "and says so all the time, also while it tries");
  works = true;
  await until(`!/no voice/i.test(document.querySelector("[data-v3-incall] [data-lalala-note]")?.innerText ?? "")`, "the note going", 45_000);
  check(true, "once the voice is there, the note goes");
} catch (error) {
  failures.push(error.message);
  console.log(`  FAIL ${error.message}`);
} finally {
  await chrome.close();
  server.stop();
}
console.log(failures.length ? `\n${failures.length} failed` : "\nok");
process.exit(failures.length ? 1 : 0);
