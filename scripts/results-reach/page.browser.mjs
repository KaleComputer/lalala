// A result the user waits for reaches them, in a real page (Tim, 31 Dec): held while he talks, it plays after
// the answer; talked over, it goes on from the sentence he cut; the chat marks it until then; the message
// he sends names what he hasn't heard; and hanging up loses nothing.
// Its own lalala (temp state, its own port, no T3) and a headless, muted Chrome with a silent microphone.
// The player and its audio clock are the real ones; only the voice is a plain sound of a set length.
// Run: node scripts/results-reach/page.browser.mjs   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { beforeLoadSource } from "../v3/fixture.mjs";
import { launchChrome, sleep, startServer } from "../v3/lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SENTENCE_S = 1.6;
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
};

const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-results-"));
const silence = NodePath.join(temp, "silence.wav");
{
  const wav = Buffer.alloc(44 + 48_000 * 2 * 5);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48_000, 24);
  wav.writeUInt32LE(96_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  NodeFS.writeFileSync(silence, wav);
}

const HARNESS = `globalThis.__sent = []; globalThis.__testHarness = {
  send: async (command) => { __sent.push({ text: command.message.text, id: command.message.messageId }); return null; },
  alive: async () => true,
};`;
// The session and what it plays: every sentence that starts, and every one that played to its end.
const LISTEN = `Promise.all([import("/src/voice/speech.ts"), import("/src/voice/player.ts")]).then(([{ VoiceSession }, { SpeechPlayer }]) => {
  globalThis.__heard = [];
  document.addEventListener("lalala:heard", (event) => __heard.push(...event.detail));
  const start = VoiceSession.prototype.start;
  VoiceSession.prototype.start = function (...args) { globalThis.__session = this; return start.apply(this, args); };
  SpeechPlayer.prototype.stream = async function (sentence) {
    await new Promise((resolve) => setTimeout(resolve, 30));
    this.chunk(sentence, new Float32Array(Math.round(this.context.sampleRate * ${SENTENCE_S})).fill(0.01));
    sentence.done = true;
    sentence.wake?.();
    sentence.wake = null;
  };
})`;
const bridge = (event) => `import("/src/t3/bridge.ts").then(({ applyBridgeEvent }) => applyBridgeEvent(${event}))`;
const hello = `(async () => {
  const config = await fetch("/__lalala/config").then((r) => r.json());
  const { applyBridgeEvent } = await import("/src/t3/bridge.ts");
  applyBridgeEvent({ type: "hello", connected: true, error: null, workspaceRoot: config.workspaceRoot, shell: { id: "brain-test", projectId: "standalone-project", title: "brain", createdAt: new Date(Date.now() - 3600_000).toISOString(), runtimeMode: "full-access", interactionMode: "default", active: true }, rows: [], context: null, asks: [], agents: [], inbox: { items: [], digestAt: null } });
})()`;

const server = await startServer(root);
const chrome = await launchChrome({
  args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${silence}`, "--autoplay-policy=no-user-gesture-required"],
});
const { page, until, cdp } = chrome;
let run = 0;
const row = (id, type, text, extra = {}) => {
  const at = new Date().toISOString();
  return page(
    bridge(JSON.stringify({ type: "row", row: { visibility: "local", item: { id, type, text, streaming: false, parentItemId: null, startedAt: at, updatedAt: at, runId: `run${run}`, attachments: [], ...extra } } })),
  );
};
/** His words, as the call hears them, taken by the thread. */
const says = async (text) => {
  const before = await page(`__sent.length`);
  await page(`__session.events.onUtterance(${JSON.stringify(text)})`);
  await until(`__sent.length > ${before}`, `"${text}" sent`);
  const sent = (await page(`__sent`)).at(-1);
  run += 1;
  await row(`u${run}`, "user_message", sent.text, { messageId: sent.id });
  await sleep(50);
  return sent.text;
};
const answers = (text) => row(`a${run}`, "assistant_message", text);
const result = (id, text) => row(id, "assistant_message", `[new topic] ${text}`);
const marks = () => page(`[...document.querySelectorAll("[data-v3-unread]")].map((el) => el.closest("[data-v3-message]").innerText.split("\\n")[0])`);
const heard = () => page(`__heard`);
/** His voice over the reply: it goes silent and waits, as the frame loop does it. */
const HOLD = `(() => { const s = __session; s.holdAt = s.heldVoiceAt = performance.now(); s.player.hold(); })()`;
const times = (list, text) => list.filter((entry) => entry === text).length;

try {
  await chrome.size(1200, 900, false);
  await cdp("Network.enable");
  await cdp("Network.setBlockedURLs", { urls: ["*/__lalala/t3/events*"] });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `${HARNESS}\n${beforeLoadSource()}` });
  await chrome.navigate(server.url);
  await until(`!!document.querySelector("[data-v3-composer] textarea") && !document.getElementById("lala-boot")`, "the chat");
  await page(hello);
  await page(LISTEN);
  await page(`import("/src/voice/settingsStore.ts").then((s) => globalThis.__oneThing = s.syncedSettings().labs.oneThing)`);
  await chrome.click("[data-v3-call]");
  await until(`globalThis.__session?.active === true`, "the call", 30_000);
  await sleep(500);

  console.log("\na result comes in before the answer to his words");
  await says("How is the harness?");
  await result("r1", "Sarah: one decision. It waits for the listener. Is that okay?");
  await sleep(400);
  check((await heard()).length === 0 && (await page(`__session.player.speaking`)) === false, "it waits for the answer");
  check((await marks()).length === 1, `the chat marks it "Not heard yet" (${JSON.stringify(await marks())})`);
  await chrome.screenshot(NodePath.join(SHOTS, "results-unread.png"));
  await answers("The first version is ready.");
  await until(`__session.player.current === "Sarah: one decision."`, "the result after the answer", 8_000);
  check((await heard()).includes("The first version is ready."), "the answer played first, the result right after it");

  console.log("\nhe talks over it");
  await until(`__session.player.cutAt() >= 1 || __session.player.timeline[__session.player.cutAt()]?.text === "It waits for the listener."`, "its second sentence", 5_000);
  await sleep(300);
  await page(HOLD);
  await sleep(300);
  await page(`(() => { const s = __session; s.bargeIn("Tim kept talking", ""); s.inSpeech = false; s.turnVoiced = false; })()`);
  await sleep(100);
  check(times(await heard(), "Sarah: one decision.") === 1 && !(await heard()).includes("Is that okay?"), "only its first sentence counts as heard");
  check((await marks()).length === 1, "it stays marked");
  const second = await says("What do Max and Karel need?");
  check(/\[held: 1 result the user has NOT heard yet, [^\]]*result, only its start was heard "Sarah: one decision\./.test(second), `his next message says so (${JSON.stringify(second.slice(second.indexOf("[held"), second.indexOf("[canvas")))})`);

  console.log("\nthe next result comes in while he waits for that answer");
  await result("r2", "The email: it is due today.");
  await answers("They need two things from you.");
  await until(`__heard.includes("The email: it is due today.")`, "both results", 25_000);
  const all = await heard();
  check(
    JSON.stringify(all) ===
      JSON.stringify(["The first version is ready.", "Sarah: one decision.", "They need two things from you.", "It waits for the listener.", "Is that okay?", "The email: it is due today."]),
    `each sentence was heard once, in order: ${JSON.stringify(all)}`,
  );
  check((await marks()).length === 0, "nothing is marked any more");

  console.log("\na result behind an answer he has since followed up, in the same reply");
  await says("And the shares?");
  const early = new Date(Date.now() - 2_000).toISOString();
  await row("late", "assistant_message", "An old answer. [new topic] Mira: four builders are on it.", { startedAt: early });
  await answers("Next, the shares.");
  await until(`__heard.includes("Mira: four builders are on it.")`, "the result", 10_000);
  check(!(await heard()).includes("An old answer."), "the old answer stays unsaid, the result behind it is heard");

  console.log("\nsentences that come in while the reply is on hold");
  await says("Tell me more.");
  await answers("The first part. Two is longer. Three is the last.");
  await until(`__session.player.speaking`, "the answer");
  await page(HOLD);
  // Long enough for the other two to be ready, too short for the call to let the reply go on.
  await sleep(350);
  check(await page(`__session.player.holding`), "it is on hold");
  const cut = await page(`__session.player.stop("barge-in: test")`);
  check(cut.length === 3, `all three count as not heard (${JSON.stringify(cut.map(({ text }) => text))})`);
  check(!(await heard()).includes("Three is the last."), "and none as heard");

  console.log("\nan answer that ends on the same words as a result he has heard, talked over there");
  await says("What did Sarah say?");
  await answers("The build is done.");
  await result("same", "Sarah: a new time. Is that fine?");
  await until(`__heard.includes("Is that fine?")`, "the result", 12_000);
  await says("And the other one?");
  await answers("It moves too. Is that fine?");
  await until(`__session.player.timeline[__session.player.cutAt()]?.text === "Is that fine?"`, "the answer's question", 8_000);
  await sleep(200);
  await page(HOLD);
  await sleep(300);
  await page(`(() => { const s = __session; s.bargeIn("Tim kept talking", ""); s.inSpeech = false; s.turnVoiced = false; })()`);
  const waits = await page(`__session.waitingTopics.length`);
  check(waits === 0, `the result he heard doesn't come back (${waits})`);
  const said = await says("Yes.");
  check(/\[unheard: the user has NOT heard "Is that fine\?"\]/.test(said), `the answer's cut question is named (${JSON.stringify(said.slice(5, said.indexOf("[canvas")))})`);
  await answers("Okay.");

  console.log("\na cough in the last few ms of a sentence");
  await says("And the last one?");
  await answers("Sure.");
  await result("cough", "Mira: the first. Then the second. Then the third.");
  await until(`(() => { const p = __session.player, span = p.timeline[0]; return span?.text === "Mira: the first." && p.context.currentTime > span.endAt - 0.3; })()`, "the end of its first sentence", 12_000);
  await page(`(() => {
    const s = __session, context = s.player.context;
    // The clock 3 ms before the sentence's end, for the hold only.
    Object.defineProperty(context, "currentTime", { value: s.player.timeline[0].endAt - 0.003, configurable: true });
    s.holdAt = s.heldVoiceAt = performance.now();
    s.player.hold();
    delete context.currentTime;
    s.player.release();
  })()`);
  await until(`(() => { const p = __session.player; return p.timeline[2]?.startAt < p.context.currentTime - 0.2; })()`, "its third sentence", 8_000);
  await page(HOLD);
  await sleep(300);
  await page(`(() => { const s = __session; s.bargeIn("Tim kept talking", ""); s.inSpeech = false; s.turnVoiced = false; })()`);
  const back = await page(`__session.topics.held.map(({ text }) => text)`);
  check(JSON.stringify(back) === JSON.stringify(["Then the third."]), `only the sentence he cut comes back (${JSON.stringify(back)})`);
  await says("Go on.");
  await answers("Okay.");
  await until(`__heard.includes("Then the third.")`, "the rest", 12_000);

  console.log("\nhanging up while one waits");
  await says("One more question.");
  await result("r3", "Sarah: the last test passed.");
  await sleep(300);
  await page(`(document.querySelector("[data-v3-call-end]") ?? document.querySelector("[data-v3-call]")).click()`);
  await until(`__session.active === false`, "the end of the call");
  await sleep(300);
  check((await marks()).length === 1, "it is still marked after the call");
  await chrome.size(393, 852, true);
  await sleep(500);
  await chrome.screenshot(NodePath.join(SHOTS, "results-unread-phone.png"));
  await chrome.size(1200, 900, false);
  const count = await page(`__sent.length`);
  await page(`document.querySelector("[data-v3-composer] textarea").focus()`);
  await cdp("Input.insertText", { text: "typed later" });
  await sleep(100);
  await chrome.click("[data-v3-composer] .v3-send");
  await until(`__sent.length > ${count}`, "the typed words");
  const typed = (await page(`__sent`)).at(-1).text;
  check(/\[unheard: the user has NOT heard [^\]]*result "Sarah: the last test passed\."/.test(typed), `the typed message names it (${JSON.stringify(typed.slice(typed.indexOf("[unheard"), typed.indexOf("[canvas")))})`);
  if ((await marks()).length > 0) await chrome.click("[data-v3-unread]");
  await sleep(200);
  check((await marks()).length === 0, "a tap marks it as read");
  const logs = NodePath.join(server.temp, "logs");
  await sleep(1_200);
  const errors = NodeFS.readdirSync(logs).filter((f) => f.startsWith("sessions-")).flatMap((f) => NodeFS.readFileSync(NodePath.join(logs, f), "utf8").split("\n").filter((l) => /"type":"error"/.test(l)));
  if (errors.length > 0) console.log(`errors logged:\n${errors.slice(0, 5).map((l) => l.slice(0, 300)).join("\n")}`);
} catch (error) {
  failures.push(error.message);
  console.log(`  FAIL ${error.message}`);
} finally {
  await chrome.close();
  server.stop();
  NodeFS.rmSync(temp, { recursive: true, force: true });
}
console.log(failures.length ? `\n${failures.length} failed` : "\nok");
process.exit(failures.length ? 1 : 0);
