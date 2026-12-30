// lalala v3: words the user said carry the voice mark from the page to the harness (which puts them into
// the brain's running turn), typed words never do (Tim, 30 Dec). On a page with a fake microphone that
// plays a spoken sentence (macOS `say`): a recording sent straight from the composer's mic, a typed
// message, and a call. Needs the computer's shared speech service (5797) for the transcripts, read only.
// Starts its own lalala (temp state, its own port, no T3) and a headless, muted Chrome.
// Run: node scripts/v3/voicepreempt.browser.mjs
import { execFileSync } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { beforeLoadSource, seedSource } from "./fixture.mjs";
import { launchChrome, sleep, startServer } from "./lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};
const shared = await fetch("http://127.0.0.1:5797/health").then((r) => r.text()).then((t) => t.includes('"ready"')).catch(() => false);
if (!shared) {
  console.error("  FAIL no shared speech service on 5797: nothing can be heard");
  process.exit(1);
}

const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-voicepreempt-"));
const wav = NodePath.join(temp, "speech.wav");
execFileSync("say", ["-o", NodePath.join(temp, "speech.aiff"), "Please add a waveform to the chat box while I am recording my voice. [[slnc 5000]]"]);
execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@48000", "-c", "1", NodePath.join(temp, "speech.aiff"), wav]);

const HARNESS = `globalThis.__sent = []; globalThis.__testHarness = {
  send: async (command) => { __sent.push({ at: Date.now(), text: command.message.text, id: command.message.messageId, spoken: command.message.spoken }); return null; },
  alive: async () => true,
};`;
const server = await startServer(root, { env: { LALALA_LOCAL_PORT: "5797" } });
const chrome = await launchChrome({
  args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}`, "--autoplay-policy=no-user-gesture-required"],
});
const sent = () => chrome.page(`__sent`);
try {
  const { page, until, cdp } = chrome;
  await chrome.size(1440, 900, false);
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `${HARNESS}\n${beforeLoadSource()}` });
  await chrome.navigate(server.url);
  await until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
  await page(seedSource({ turns: 4 }));

  await page(`document.querySelector("[data-v3-composer] textarea").focus()`);
  await cdp("Input.insertText", { text: "typed words" });
  await sleep(100);
  await chrome.click("[data-v3-composer] .v3-send");
  await until(`__sent.length === 1`, "the typed send");
  const [typed] = await sent();
  check(typed.text.includes("typed words") && typed.spoken === undefined, "typed words carry no voice mark");

  await chrome.click("[data-v3-mic]");
  await until(`document.querySelector("[data-v3-composer]").hasAttribute("data-recording")`, "the recording");
  await sleep(4_500);
  await chrome.click("[data-v3-composer] .v3-send");
  await until(`__sent.length === 2`, "the send from the mic", 20_000);
  const mic = (await sent())[1];
  check(/waveform|chat|recording|voice/i.test(mic.text) && mic.spoken === true, `a recording sent from the mic carries it (${JSON.stringify(mic.text.slice(0, 60))})`);

  // The words dictated, looked at and then sent with a tap of their own: a written message.
  await chrome.click("[data-v3-mic]");
  await until(`document.querySelector("[data-v3-composer]").hasAttribute("data-recording")`, "the second recording");
  await sleep(4_500);
  await chrome.click("[data-v3-rec]");
  await until(`!document.querySelector("[data-v3-composer]").hasAttribute("data-recording") && document.querySelector("[data-v3-composer] textarea").value.length > 3`, "the words in the field", 20_000);
  await chrome.click("[data-v3-composer] .v3-send");
  await until(`__sent.length === 3`, "the dictated send");
  check((await sent())[2].spoken === undefined, "words dictated into the field and sent later are a written message");

  await page(`document.querySelector("[data-v3-call]")?.click()`);
  await until(`__sent.length >= 4`, "words said in a call", 60_000);
  const call = (await sent())[3];
  check(/waveform|chat|recording|voice/i.test(call.text) && call.spoken === true, `words said in a call carry it (${JSON.stringify(call.text.slice(0, 60))})`);
  const all = await sent();
  check(new Set(all.map((s) => s.id)).size === all.length, "no message was sent twice");
  const logs = NodePath.join(server.temp, "logs");
  await sleep(1_500);
  const lines = NodeFS.readdirSync(logs).filter((f) => f.startsWith("sessions-")).flatMap((f) => NodeFS.readFileSync(NodePath.join(logs, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  const said = lines.find((l) => l.type === "utterance");
  const went = lines.find((l) => l.type === "send" && said && l.t >= said.t);
  const gap = said && went ? Date.parse(went.t) - Date.parse(said.t) : null;
  check(gap !== null && gap < 300, `heard to handed over: ${gap} ms`);
} catch (error) {
  failures.push(error.message);
  console.log(`  FAIL ${error.message}`);
} finally {
  await chrome.close();
  server.stop();
  NodeFS.rmSync(temp, { recursive: true, force: true });
}
if (failures.length > 0) {
  console.error(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nok");
