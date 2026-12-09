// lalala: a file of the app's code that fails or never arrives must not leave the page on the boot
// screen for good. 9 Dec: Tim's phone through the NetBird proxy loaded the page and the Vite client,
// then nothing; no retry, nothing logged, twice in a row. The boot screen now hears the app's
// dynamic import and a load where no file arrives for 20 s, logs boot.failed and reloads by itself.
// Run: node scripts/v3/bootstall.browser.mjs   (its own lalala and a headless, muted Chrome)
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

const bootLines = (server) => {
  const dir = NodePath.join(server.temp, "logs");
  if (!NodeFS.existsSync(dir)) return [];
  return NodeFS.readdirSync(dir)
    .filter((name) => name.startsWith("sessions-"))
    .flatMap((name) => NodeFS.readFileSync(NodePath.join(dir, name), "utf8").split("\n"))
    .filter((line) => line.includes('"boot.failed"'));
};

/** Loads the page with the first request for V3App.tsx failed or held, and waits for the chat. */
async function run(server, mode) {
  const chrome = await launchChrome();
  let hit = 0;
  try {
    await chrome.size(393, 852, true);
    chrome.on("Fetch.requestPaused", ({ requestId }) => {
      hit += 1;
      if (hit > 1) return void chrome.cdp("Fetch.continueRequest", { requestId }).catch(() => {});
      // The phone's case: the request goes out and its answer never comes.
      if (mode === "stall") return;
      void chrome.cdp("Fetch.failRequest", { requestId, errorReason: "ConnectionReset" }).catch(() => {});
    });
    await chrome.cdp("Fetch.enable", { patterns: [{ urlPattern: "*/src/voice/v3/V3App.tsx*", requestStage: "Request" }] });
    const start = Date.now();
    await chrome.navigate(server.url);
    const up = await chrome
      .until(`!document.getElementById("lala-boot") && !!document.querySelector(".v3")`, "the chat", 45_000)
      .then(() => true)
      .catch((error) => (console.log(`        ${String(error.message).slice(0, 300)}`), false));
    return { up, seconds: Math.round((Date.now() - start) / 1000), hits: hit };
  } finally {
    await chrome.close();
  }
}

const server = await startServer(root);
try {
  const failed = await run(server, "fail");
  check(failed.up, `a file that fails to load: the page reloads and the chat comes up (${failed.seconds} s)`);
  check(
    bootLines(server).some((line) => line.includes("didn't load")),
    "a file that fails to load: boot.failed is in the session log",
  );
  const stalled = await run(server, "stall");
  check(stalled.up, `a file that never arrives: the page reloads and the chat comes up (${stalled.seconds} s)`);
  check(
    bootLines(server).some((line) => line.includes("stalled")),
    "a file that never arrives: boot.failed (stalled) is in the session log",
  );
} finally {
  server.stop();
  NodeFS.rmSync(NodePath.join(root, "node_modules", `.vite-${server.port}`), { recursive: true, force: true });
}
await sleep(100);
console.log(failures.length ? `\n${failures.length} failed` : "\nall ok");
process.exit(failures.length ? 1 : 0);
