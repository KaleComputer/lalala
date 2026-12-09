// lalala v3: a phone page that opens with recordings held from a failed transcript (and typed words
// behind them) loads the call engine at once; if that fails, the page must still send the words and
// try the call again by itself.
// Run: node scripts/v3/heldcall.browser.mjs   (its own lalala and a headless, muted Chrome)
import * as NodePath from "node:path";
import * as NodeFS from "node:fs";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

const heldSource = `(() => {
  const now = Date.now();
  const rec = (id, ago) => ({ id, messageId: "m-" + id, commandId: "c-" + id, text: "", at: now - ago, files: [], unheard: [], pictures: 0,
    recording: { ms: 3000, info: { partial: "", speechMs: 2000, duringReply: false, spoken: [] }, tries: 2 } });
  try {
    if (!sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("lalala:outbox", JSON.stringify([
        rec("r1", 60_000), rec("r2", 50_000),
        { id: "t1", messageId: "m-t1", commandId: "c-t1", text: "typed while speech was down", at: now - 40_000, files: [], unheard: [], pictures: 0, recording: null },
      ]));
    }
  } catch {}
})();`;

const server = await startServer(root);
const chrome = await launchChrome();
const consoleLines = [];
chrome.on("Runtime.consoleAPICalled", (p) => consoleLines.push(p.args.map((a) => a.value ?? a.description ?? "").join(" ")));
chrome.on("Runtime.exceptionThrown", (p) => consoleLines.push("EXC " + JSON.stringify(p.exceptionDetails).slice(0, 400)));
try {
  await chrome.size(393, 852, true);
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoadSource() });
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: heldSource });
  // Record what the page sends to the brain.
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.__testHarness = { send: async (input) => { (globalThis.__sent ??= []).push(input); return { ok: true }; } };` });
  // The call's code fails to load the first two times (a phone link dropping a module fetch).
  let blocked = 0;
  await chrome.cdp("Fetch.enable", { patterns: [{ urlPattern: "*CallRuntime.tsx*" }] });
  chrome.on("Fetch.requestPaused", (p) => {
    if (blocked < 2) {
      blocked += 1;
      void chrome.cdp("Fetch.failRequest", { requestId: p.requestId, errorReason: "ConnectionReset" });
    } else void chrome.cdp("Fetch.continueRequest", { requestId: p.requestId });
  });
  await chrome.navigate(server.url);
  await chrome.until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
  await chrome.page(seedSource({ turns: 2 }));
  await chrome.until(`!!document.querySelector("[data-v3-crash]")`, "the call's crash bar", 10_000).catch(() => {});
  check(blocked >= 1 && (await chrome.page(`!!document.querySelector("[data-v3-crash]")`)), "the call's code failing shows 'couldn't load'");
  await chrome.until(`(globalThis.__sent ?? []).length > 0`, "the typed words sent", 25_000).catch(() => {});
  const sent = await chrome.page(`JSON.stringify(globalThis.__sent ?? [])`);
  check(sent.includes("typed while speech was down"), "typed words behind held recordings go while the call is down");
  await chrome.until(`!document.querySelector("[data-v3-crash]")`, "the call back by itself", 20_000).catch(() => {});
  check(!(await chrome.page(`!!document.querySelector("[data-v3-crash]")`)), "the call loads again by itself (no tap)");
  check(blocked === 2, "it fetched the call's code again: " + blocked);
  const outbox = JSON.parse((await chrome.page(`localStorage.getItem("lalala:outbox")`)) ?? "[]");
  check(outbox.length === 2 && outbox.every((w) => w.recording), "the two recordings stay held (never lost)");
  await sleep(14_000);
  const logs = NodePath.join(server.temp, "logs");
  for (const f of (NodeFS.existsSync(logs) ? NodeFS.readdirSync(logs) : []).filter((f) => f.startsWith("sessions-"))) {
    const text = NodeFS.readFileSync(NodePath.join(logs, f), "utf8");
    check(/"where":"boundary","what":"The call"/.test(text), "the crash is in the session log");
    check(/boundary.recovered/.test(text), "and its recovery");
    console.log("--", f); console.log(text.split("\n").filter((l) => /error|crash|outbox|"send|speech.failed|transcript|boundary/.test(l)).slice(0, 30).map((l) => l.slice(0, 300)).join("\n"));
  }
} finally {
  console.log("console:\n" + consoleLines.filter((l) => /error|crash|fail/i.test(l)).slice(0, 20).join("\n"));
  await chrome.close?.();
  server.stop();
}
if (failures.length) { console.log(`\n${failures.length} failed`); process.exitCode = 1; }
