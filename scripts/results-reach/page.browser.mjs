// A result the user waits for reaches them, in a real page (Tim, 31 Dec): held while he talks, it plays after
// the answer; talked over, it goes on from the sentence he cut; the chat marks it until then; the message
// he sends names what he hasn't heard; and hanging up loses nothing.
// Its own lalala (temp state, its own port, no T3) and a headless, muted Chrome with a silent microphone.
// The player and its audio clock are the real ones; only the voice is a plain sound of a set length.
// Run: node scripts/results-reach/page.browser.mjs [asked|main|cut|known]   (screenshots: $LALALA_V3_SHOTS, default /tmp/lalala-v3-shots)
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { beforeLoadSource } from "../v3/fixture.mjs";
import { launchChrome, sleep, startServer } from "../v3/lib.mjs";

const root = NodePath.resolve(import.meta.dirname, "../..");
const SHOTS = process.env.LALALA_V3_SHOTS ?? "/tmp/lalala-v3-shots";
const SENTENCE_S = 1.6;
// "asked", "main", "cut" or "known" runs a part of it (a minute at most), nothing all of it.
const only = process.argv[2];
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

  if (only === undefined || only === "asked") {
    console.log("\n1 Jan: a result comes in while he talks, and nothing plays it but his ask");
    const number = () => page(`document.querySelector("[data-v3-updates]")?.innerText ?? ""`);
    await says("Let's talk about the contract.");
    await page(`__session.timHasTheFloor = () => true`);
    await result("one", "[result: chat-rules] Sarah: the rules are on their card.");
    await sleep(300);
    await page(`delete __session.timHasTheFloor`);
    await answers("The contract is signed.");
    await until(`__heard.includes("The contract is signed.")`, "the answer", 8_000);
    await result("two", "[result: voices] Peter: the voices are ready. There are eight.");
    await result("three", "[result: speed] Mira: it is twice as fast.");
    await sleep(2_500);
    check((await number()) === "3 updates", `the bar counts them (${await number()})`);
    check((await marks()).length === 3, "the chat shows them, marked");
    await chrome.size(393, 852, true);
    await sleep(400);
    await chrome.screenshot(NodePath.join(SHOTS, "updates-call-phone.png"));
    await chrome.size(1200, 900, false);
    // A minute of silence, and then ten: the page's clock jumps, the call goes on.
    for (const ms of [61_000, 600_000]) {
      await page(`(() => { const now = performance.now.bind(performance); performance.now = () => now() + ${ms}; })()`);
      await sleep(1_500);
    }
    check(JSON.stringify(await heard()) === JSON.stringify(["The contract is signed."]), `nothing plays by itself, not after eleven minutes either (${JSON.stringify(await heard())})`);
    const talk = await says("And the date?");
    check(/\[held: 3 results the user has NOT heard yet, in silence until they ask or your play tag: result chat-rules /.test(talk), "the brain knows what waits");
    await answers("The fifth of January.");
    await until(`__heard.includes("The fifth of January.")`, "the answer", 8_000);
    await sleep(2_000);
    check((await heard()).length === 2, "nor after the next answer");

    await page(`__session.events.onUtterance("Updates, please.")`);
    await until(`__heard.includes("Sarah: the rules are on their card.")`, "the first one, asked for", 6_000);
    check(true, "he says \"updates\": the first plays at once, before the brain answers");
    run += 1;
    await answers("...");
    await sleep(2_500);
    check((await heard()).length === 3 && (await number()) === "2 updates", `only that one (${await number()})`);
    await chrome.click("[data-v3-updates]");
    await until(`__heard.includes("There are eight.")`, "the next one, tapped on the bar", 8_000);
    await sleep(2_000);
    check((await heard()).length === 5 && (await number()) === "1 update", `a tap on the number plays the next (${await number()})`);
    await says("Good. What else was there?");
    await answers("The speed. [play: speed]");
    await until(`__heard.includes("Mira: it is twice as fast.")`, "the one the brain brings on", 8_000);
    check((await heard()).slice(-2).join(" | ") === "The speed. | Mira: it is twice as fast.", "the brain's tag plays one, after its reply");
    check((await number()) === "" && (await marks()).length === 0, "none is left");
    check(!/\[play/.test(await page(`document.querySelector("[data-v3-chat]").innerText`)), "the tag isn't shown");
    await result("four", "[result: games] Tom: the games are in.");
    await sleep(300);
    await page(`document.querySelector("[data-v3-message] [data-v3-unread]").click()`);
    await until(`__heard.includes("Tom: the games are in.")`, "one tapped in the chat", 8_000);
    check(true, "a tap on it in the chat plays it");

    // The review's cases.
    await says("What is the date?");
    run += 1;
    await row("wake", "notification", "", { trigger: { kind: "delegated", threadId: "t", outcome: "completed", lead: "x" } });
    await answers("It is the fifth.");
    await until(`__heard.includes("It is the fifth.")`, "an answer written in a run from outside", 8_000);
    check((await number()) === "", "the answer to his words is said, whoever woke the brain");
    run += 1;
    await row("wake2", "notification", "", { trigger: { kind: "delegated", threadId: "t", outcome: "completed", lead: "x" } });
    await row("unmarked", "assistant_message", "Sarah is done with it.");
    await sleep(2_000);
    check(!(await heard()).includes("Sarah is done with it.") && (await number()) === "1 update", "what comes after it isn't, marked or not");
    await result("urgent", "[play] Tom: the server is down, please restart it.");
    await until(`__heard.includes("Tom: the server is down, please restart it.")`, "what can't wait", 8_000);
    check((await number()) === "1 update", "a result with its own play tag comes at once, and only that one");
    await chrome.click("[data-v3-updates]");
    await until(`__heard.includes("Sarah is done with it.")`, "the one that waited", 8_000);
    await sleep(1_000);
    await page(`__session.events.onUtterance("What's new?")`);
    await sleep(300);
    run += 1;
    await row(`u${run}`, "user_message", "What's new?", { messageId: (await page(`__sent`)).at(-1).id });
    await result("fresh", "Mira: one more thing is in.");
    await until(`__heard.includes("Mira: one more thing is in.")`, "the result he asked for", 8_000);
    check(true, "\"what's new?\" with nothing waiting: the result the brain answers with plays at once");
    await result("stays", "[result: stays] Peter: this one waits for the next call.");
    await sleep(300);
    await page(`(document.querySelector("[data-v3-call-end]") ?? document.querySelector("[data-v3-call]")).click()`);
    await until(`__session.active === false`, "the end of the call");
    await sleep(500);
    check((await number()) === "", "no number outside a call");
    await page(`globalThis.__session = null; document.querySelector("[data-v3-call]").click()`);
    await until(`globalThis.__session?.active === true`, "the second call", 30_000);
    await sleep(1_500);
    check((await number()) === "1 update", "what was left waits in the next call");
    await page(`__session.events.onUtterance("Any updates?")`);
    await until(`__heard.includes("Peter: this one waits for the next call.")`, "it, asked for", 8_000);
    check((await marks()).length === 0, "and plays when he asks");
    run += 1;
    await answers("...");
  }
  // From here on he taps whenever something waits and it is quiet.
  if (only !== "asked")
    await page(`(() => { const s = __session; setInterval(() => { if (s.active && s.topics.count > 0 && s.topics.wanted === null && !s.topics.awaiting(performance.now()) && !s.player?.speaking) s.playUpdate(); }, 40); })()`);
  if (only === undefined || only === "main") {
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
  // His words are on their way from here on, so nothing plays before them (a busy computer sends them late).
  await page(`(() => { const s = __session; s.bargeIn("Tim kept talking", ""); s.inSpeech = false; s.turnVoiced = false; s.topics.awaitAnswer(performance.now()); })()`);
  await sleep(100);
  check(times(await heard(), "Sarah: one decision.") === 1 && !(await heard()).includes("Is that okay?"), "only its first sentence counts as heard");
  check((await marks()).length === 1, "it stays marked");
  check((await page(`document.querySelector("[data-v3-unread]")?.textContent`)) === "Cut off", 'the chat says "Cut off"');
  const second = await says("Yeah, of course, that is fine. And what do Max and Karel need?");
  check(/\[unheard: [^\]]*result \S+, only its start was heard "Sarah: one decision\.[^\]]*NOT heard from here on: It waits for the listener\./.test(second) && !second.includes("[held:"), `the brain gets it back once, it waits no more (${JSON.stringify(second.slice(second.indexOf("[unheard"), second.indexOf("[canvas")))})`);

  console.log("\nthe next result comes in while he waits for that answer");
  await result("r2", "The email: it is due today.");
  await answers("They need two things from you.");
  await until(`__heard.includes("The email: it is due today.")`, "the next result", 25_000);
  await sleep(5_000);
  const all = await heard();
  check(
    JSON.stringify(all) ===
      JSON.stringify(["The first version is ready.", "Sarah: one decision.", "They need two things from you.", "The email: it is due today."]),
    `the one he cut never starts again, the next is heard: ${JSON.stringify(all)}`,
  );
  await page(`document.querySelector("[data-v3-unread]")?.click()`);
  await until(`document.querySelectorAll("[data-v3-unread]").length === 0`, "a tap taking the mark off", 3_000);

  console.log("\none the brain takes back while it plays");
  await says("What else?");
  await answers("One came in.");
  await result("long", "[result: long-one] Tom: the first part. The second part. The third part.");
  await until(`__session.player.timeline[__session.player.cutAt()]?.text === "The second part."`, "its second sentence", 12_000);
  await says("That is settled already.");
  await answers("[drop: long-one] Okay, settled.");
  await until(`__heard.includes("Okay, settled.")`, "the answer", 8_000);
  await sleep(2_500);
  const taken = await heard();
  check(taken.includes("Tom: the first part.") && !taken.includes("The third part."), `it stops at once and stays away (${JSON.stringify(taken.slice(-3))})`);
  check((await marks()).length === 0, "and isn't marked");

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
  await until(`__heard.includes("Then the third.")`, "the rest after the cough", 12_000);
  check(times(await heard(), "Mira: the first.") === 1 && times(await heard(), "Then the second.") === 1, "a cough holds it, and it goes on; nothing twice");

  console.log("\nresults that are outdated by the time he could hear them");
  await sleep(100);
  await says("What is new?");
  const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);
  await result("old", "[result: ready-time] Mira: ready at eleven.");
  await result("colour", "[result: button-colour] Sarah: should the button be blue?");
  await result("true", "[result: posters] Mira: the posters are better.");
  await result("past", `[result: call-karel until=${clock(Date.now() - 120_000)}] Tom: call Karel now.`);
  await result("new", "[result: ready-time] Mira: ready at twelve.");
  await sleep(300);
  const waiting = await marks();
  check(waiting.length === 3 && !waiting.includes("Mira: ready at eleven.") && !waiting.includes("Tom: call Karel now."), `the replaced one and the one whose time passed don't wait (${JSON.stringify(waiting)})`);
  // He decided it on Telegram: no tag of the page rides on that message, the brain's reply says it.
  await row("telegram", "user_message", "[telegram] make the button blue");
  await answers("[outdated: button-colour] Blue it is.");
  await until(`__heard.includes("Mira: ready at twelve.")`, "the newest result", 20_000);
  await sleep(1_500);
  const after = await heard();
  const said4 = after.slice(after.indexOf("Blue it is."));
  check(JSON.stringify(said4) === JSON.stringify(["Blue it is.", "Mira: the posters are better.", "Mira: ready at twelve."]), `only what is still true plays, in order: ${JSON.stringify(said4)}`);
  check((await marks()).length === 0, "nothing stays marked");
  check(!/\[(result|outdated)/.test(await page(`document.querySelector("[data-v3-chat]").innerText`)), "the chat shows no tag");
  const told = await says("Thanks, what else?");
  check(/\[unheard: [^\]]*result call-karel, its time passed "Tom: call Karel now\."/.test(told), "the brain is told whose time passed");
  await answers("Nothing else.");

  console.log("\nthe rest of a result cut off by an outside message, outdated before it plays");
  await says("And then?");
  await answers("Wait.");
  await until(`__heard.includes("Wait.")`, "the answer", 8_000);
  run += 1;
  const half = `run${run}`;
  await row("half", "assistant_message", "[new topic] [result: rest] Mira: the start is here. The rest is", { runId: half, cut: true });
  await until(`__heard.includes("Mira: the start is here.")`, "its first sentence", 8_000);
  await row("note", "notification", "", { runId: half, trigger: { kind: "delegated", threadId: "t", outcome: "completed", lead: "x" } });
  await page(`__session.speak("Something else.", true)`);
  await page(`__session.topics.awaitAnswer(performance.now())`);
  await page(`import("/src/voice/results.ts").then((r) => globalThis.__results = r)`);
  await row("again", "assistant_message", "[new topic] [result: rest] Mira: the start is here. The rest is outdated by now.", { runId: half });
  await sleep(300);
  const rest = await page(`__results.waitingLines(__session.waitingTopics)`);
  check(rest.length === 1 && rest[0].startsWith("result rest"), `the rest waits for the answer and keeps its name (${JSON.stringify(rest)})`);
  await says("I know the rest.");
  await answers("[outdated: rest] Good.");
  await until(`__heard.includes("Good.")`, "the answer", 8_000);
  await sleep(2_500);
  check(!(await heard()).includes("The rest is outdated by now.") && (await marks()).length === 0, "it never plays, and nothing stays marked");

  }
  if (only === undefined || only === "cut") {
  console.log("\nonce he has begun to hear one, no way back into the talk (final review)");
  // Every start of a sentence, also of one that is said again.
  await page(`(() => { globalThis.__starts = []; const P = Object.getPrototypeOf(__session.player); const schedule = P.schedule;
    P.schedule = function (samples, sentence, index) { if (index === 0) __starts.push(sentence.text); return schedule.call(this, samples, sentence, index); }; })()`);
  const BARGE = `(() => { const s = __session; s.bargeIn("Tim kept talking", ""); s.inSpeech = false; s.turnVoiced = false; })()`;
  const hears = (text, ms) =>
    until(`__session.player.timeline[__session.player.cutAt()]?.text === ${JSON.stringify(text)} && __session.player.heardMs() > ${ms}`, text, 12_000);
  /** He talks on after the cut: what starts from then on, the answer first. */
  const afterCut = async (question, answer) => {
    await page(`__starts.length = 0`);
    const message = await says(question);
    await answers(answer);
    await until(`__heard.includes(${JSON.stringify(answer)})`, answer, 8_000);
    await sleep(2_500);
    return [await page(`__starts`), message];
  };

  await says("Go on one.");
  await answers("Okay one.");
  await row("alpha", "assistant_message", "[new topic] Alpha: first part. Second part of it. ", { streaming: true });
  await hears("Alpha: first part.", 1_100);
  await page(`(() => { const s = __session; s.holdAt = s.heldVoiceAt = performance.now(); s.player.hold(); s.timHasTheFloor = () => true; })()`);
  await row("alpha", "assistant_message", "[new topic] Alpha: first part. Second part of it. Third part of alpha.");
  await sleep(150);
  await page(BARGE);
  await page(`delete __session.timHasTheFloor`);
  const [alpha, tag] = await afterCut("What about lunch?", "Lunch is at one.");
  check(JSON.stringify(alpha) === JSON.stringify(["Lunch is at one."]), `a sentence that came in while he talked over it stays away too (${JSON.stringify(alpha)})`);
  check(/only its start was heard "Alpha: first part\./.test(tag) && !tag.includes("[held:"), "and the brain is told its start was heard");

  for (const [name, change] of [
    ["Bravo", `__session.reopenMic(true)`],
    ["Charlie", `(() => { __session.player.heardVoice = "other"; __session.player.switchVoice(); })()`],
  ]) {
    await says(`Go on ${name}.`);
    await answers(`Okay ${name}.`);
    await result(name, `${name}: first part. Then more.`);
    await hears(`${name}: first part.`, 1_100);
    await page(change);
    await sleep(200);
    await hears(`${name}: first part.`, 300);
    await page(HOLD);
    await page(BARGE);
    const [starts] = await afterCut(`And after ${name}?`, `Nothing after ${name}.`);
    check(JSON.stringify(starts) === JSON.stringify([`Nothing after ${name}.`]), `${name === "Bravo" ? "a new audio route" : "a voice switch"} doesn't make a heard start unheard (${JSON.stringify(starts)})`);
  }

  await says("Go on echo.");
  await answers("Okay echo.");
  await result("Echo", "[result: echo] Echo: first part. Echo goes on. Echo ends.");
  await hears("Echo: first part.", 1_100);
  await page(HOLD);
  await row("echo-out", "assistant_message", "[outdated: echo]");
  await sleep(100);
  check(await page(`__session.player.holding`), "a cough has it on hold as the brain takes it back");
  await sleep(3_500);
  check(!(await heard()).includes("Echo goes on."), "it doesn't go on after the cough");
  while ((await marks()).length > 0) {
    await page(`document.querySelector("[data-v3-unread]").click()`);
    await sleep(100);
  }

  }
  if (only === undefined || only === "known") {
    console.log("\n1 Jan: three results of one name, the same time in each");
    const from = (await heard()).length;
    const since = async () => (await heard()).slice(from);
    await says("Yes, a new canvas please.");
    await answers("The worker changes it now.");
    await result("jan-a", "[result: full-version-time] Mira: Cleo's full version is now expected around 12:30 instead of 2, because it doesn't wait for the fix anymore. The fix goes in later today.");
    await until(`__heard.includes("The fix goes in later today.")`, "the first one", 20_000);
    await result("jan-b", "[result: full-version-time] Mira: Cleo's full version is expected around 12:30. And one correction you need before Cleo plays. It is about the flashing.");
    await until(`__session.player.timeline[__session.player.cutAt()]?.text === "Mira: And one correction you need before Cleo plays."`, "the second one, without the time", 12_000);
    await sleep(1_100);
    await page(HOLD);
    await page(`(() => { const s = __session; s.bargeIn("Tim kept talking", ""); s.inSpeech = false; s.turnVoiced = false; s.topics.awaitAnswer(performance.now()); })()`);
    await result("jan-c", "[result: full-version-time] Mira: Cleo's full version is expected around 12:30, games included. You can also end any game with Esc.");
    const message = await says("Okay, what about the sounds?");
    check(/\[held: 1 result the user has NOT heard yet, [^\]]*The user HAS heard these, never write them again: [^\]]*instead of 2[^\]]*only its first words "Mira: [^\]]*not said again "Mira: /.test(message), `the brain is told what he has heard (${JSON.stringify(message.slice(message.indexOf("[held"), message.indexOf("[canvas")))})`);
    await answers("The sounds are in.");
    await until(`__heard.includes("You can also end any game with Esc.")`, "the third one", 20_000);
    const now = await since();
    check(
      JSON.stringify(now) ===
        JSON.stringify(["The worker changes it now.", "Mira: Cleo's full version is now expected around 12:30 instead of 2, because it doesn't wait for the fix anymore.", "The fix goes in later today.", "The sounds are in.", "Mira: games included.", "You can also end any game with Esc."]),
      `12:30 is said once: ${JSON.stringify(now)}`,
    );
    check((await marks()).length === 0, "nothing stays marked");
    await says("Good.");
    await answers("Okay then.");
    await until(`__heard.includes("Okay then.")`, "the answer", 8_000);
  }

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
  check(/\[unheard: the user has NOT heard [^\]]*result \S+ "Sarah: the last test passed\."/.test(typed), `the typed message names it (${JSON.stringify(typed.slice(typed.indexOf("[unheard"), typed.indexOf("[canvas")))})`);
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
