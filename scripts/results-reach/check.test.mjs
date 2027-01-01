// A result from outside the user waits for always reaches them (Tim, 31 Dec: "updates are not coming in …
// then you say you told me, you did not tell me"). That morning's call is replayed: when results and
// answers came, when he talked and how soon after a reply; the words are made up. Until then the app
// threw a held result away as soon as a newer answer of the brain played.
// Run: node --experimental-strip-types --no-warnings --test scripts/results-reach/check.test.mjs
// Against other rules: TOPIC_HOLD=/path/to/topicHold.ts (the file before the fix loses results).
import "../v3/resolve.mjs";

import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const { TopicHold, unheardLines, MAX_FALSE_STARTS } = await import(
  process.env.TOPIC_HOLD ? pathToFileURL(process.env.TOPIC_HOLD).href : "../../src/voice/topicHold.ts"
);
const { QUESTION_PAUSE_MS, RESULT_PAUSE_MS } = await import("../../src/voice/oneThing.ts");
const results = await import("../../src/voice/results.ts");
const { heldTag, tagLine, takeUnheard, heldLines, withHeard, withSentence, withWhole, NO_RESULTS } = results;
const { ANY_RESULT_TAG, hideResultTags, OPEN_RESULT_TAG, outdatedNames, resultMarks, withExpired, withOpened, withOutdated } = results;
const { shortId } = await import("../../src/voice/inbox/capture.ts");
const { chatReplyText } = await import("../../src/voice/chatText.ts");
const { newsIn } = await import("../../src/voice/heardNews.ts");
const { isHeardLine, takeHeard, withBegun, withNews, withRead } = results;
const { withCanvas } = await import("../../src/voice/brief.ts");
const { chatUserText } = await import("../../src/voice/chatText.ts");

const TICK = 100;
const TAIL = 600;

/**
 * A call played against the hold's rules. `turns`: he talks for `talk` s, starting `after` s once it has
 * been quiet (or `over` s into the answer before it), and the brain's answer comes `answer` s after his
 * words went, playing `plays` s (`ask`: it ends in a question). `results`: `[turn, s after his words
 * went, name, seconds it plays]`. He listens to a result that plays, unless `cuts` has his voice `s`
 * seconds into its first playback.
 */
function call({ turns, results: incoming, cuts = {}, end = 60 }) {
  const old = typeof new TopicHold().supersede === "function";
  const hold = new TopicHold();
  if (old) hold.setQuiet(60_000);
  else hold.setPauses(QUESTION_PAUSE_MS, RESULT_PAUSE_MS);
  const log = [];
  const reached = new Map();
  let queue = []; // what the player has: { name, left, result, text }
  let audibleUntil = -1e9;
  let turn = 0;
  let talkingUntil = null;
  let quietSince = 0;
  let sentAt = null;
  let answerAt = null;
  let answerFrom = null;
  let due = [];
  let done = null;
  const cut = { ...cuts };
  const drop = (parts, why) => parts.forEach((part) => log.push(`${why} ${Array.isArray(part) ? part[0] : part}`));
  for (let now = 0; now < 3_600_000; now += TICK) {
    const next = turns[turn];
    const playing = queue[0];
    const heardS = playing?.result ? (playing.whole - playing.left) / 1000 : 0;
    const bursts = playing?.result && cut[playing.name] !== undefined && heardS >= cut[playing.name];
    // He starts to talk: after the quiet, over the answer, or over a result.
    if (talkingUntil === null && sentAt === null && next) {
      const over = next.over !== undefined && answerFrom !== null && now - answerFrom >= next.over * 1000;
      const free = !playing && now >= audibleUntil && now - Math.max(quietSince, audibleUntil) >= (next.after ?? 1e9) * 1000;
      if (over || free || bursts) {
        talkingUntil = now + next.talk * 1000;
        if (bursts) delete cut[playing.name];
        if (playing) {
          log.push(`cut ${playing.name}`);
          const rest = queue;
          queue = [];
          audibleUntil = now;
          if (playing.result) {
            const sentence = { text: playing.name, topic: undefined, switching: true, part: playing.name };
            if (old || !hold.giveBack([sentence], heardS * 1000)) log.push(`lost ${playing.name}`);
            else reached.set(playing.name, playing.left);
          }
          assert.ok(rest.length >= 1);
        }
        answerFrom = null;
      }
    }
    const talking = talkingUntil !== null && now < talkingUntil;
    if (talkingUntil !== null && !talking) {
      talkingUntil = null;
      sentAt = now;
      quietSince = now;
      drop(hold.awaitAnswer(now, false), "lost");
      answerAt = now + turns[turn].answer * 1000;
      for (const [of, s, name, plays] of incoming) if (of === turn) due.push({ at: now + s * 1000, name, plays, startedAt: now + s * 1000 - 500 });
    }
    // The player.
    if (queue[0]) {
      queue[0].left -= TICK;
      audibleUntil = now + TICK;
      if (queue[0].left <= 0) {
        const { name, result } = queue.shift();
        log.push(`heard ${name}`);
        if (result) reached.set(name, 0);
      }
    }
    const busy = () => talking || queue.length > 0 || now < audibleUntil + TAIL;
    const play = (name, seconds, result, text) => {
      hold.said?.(text, result);
      assert.equal(talking, false, `${name} starts while he talks`);
      queue.push({ name, left: seconds * 1000, whole: seconds * 1000, result });
    };
    if (sentAt !== null && now >= answerAt) {
      const { plays, ask } = turns[turn];
      hold.answered();
      if (old) drop(hold.supersede(answerAt - 500, undefined), "lost");
      play(`answer ${turn + 1}`, plays, false, ask ? "Okay?" : "Okay.");
      answerFrom = now;
      sentAt = null;
      turn += 1;
    }
    for (const one of due.filter(({ at }) => at <= now)) {
      const sentence = { text: one.name, topic: undefined, switching: true, part: one.name, at: one.startedAt };
      reached.set(one.name, one.plays * 1000);
      if (hold.hold(sentence, busy(), now)) log.push(`held ${one.name}`);
      else play(one.name, one.plays, true, "Done.");
    }
    due = due.filter(({ at }) => at > now);
    for (const { part } of hold.next(busy(), now)) play(part, reached.get(part) / 1000, true, "Done.");
    if (turn >= turns.length && queue.length === 0 && due.length === 0 && !talking) {
      done ??= now;
      if (now - done > end * 1000) break;
    } else done = null;
  }
  return { log, left: hold.count, missed: [...reached].filter(([, left]) => left > 0).map(([name]) => name) };
}

// 09:33 to 09:51 on 31 Dec: seconds as in the session log.
const MORNING = {
  turns: [
    { after: 1, talk: 23, answer: 17, plays: 36 },
    { over: 35, talk: 17, answer: 5, plays: 14 },
    { after: 1.1, talk: 150, answer: 75, plays: 36 },
    { after: 3.3, talk: 64, answer: 6, plays: 17 },
    { after: 1.6, talk: 128, answer: 6, plays: 37 },
    { after: 2.4, talk: 11, answer: 3, plays: 34, ask: true },
    { over: 34, talk: 11, answer: 14, plays: 17 },
    { after: 0.5, talk: 3, answer: 5, plays: 19 },
    { after: 1.8, talk: 8, answer: 4, plays: 19, ask: true },
    { over: 19, talk: 5, answer: 3, plays: 13, ask: true },
    { after: 1, talk: 6, answer: 2, plays: 3 },
    { after: 2.3, talk: 9, answer: 27, plays: 4 },
    { after: 0.5, talk: 22, answer: 3, plays: 33 },
    { after: 0.1, talk: 7, answer: 3, plays: 9 },
    { over: 9, talk: 22, answer: 5, plays: 10 },
  ],
  results: [
    [0, 34, "sarah: one decision", 14],
    [1, 0.3, "mira: the next version", 13],
    [1, 0.4, "mira: two corrections", 15],
    [1, 34, "sarah: fine with live games", 28],
    [2, 82, "mira: four builders", 26],
    [2, 141, "the email, due today", 45],
    [3, 63, "sarah: a flicker solution", 24],
    [5, 23, "mira: it is serverless", 9],
    [11, 35, "your shares", 30],
    [11, 54, "the contract isn't there", 25],
    [12, 41, "not signed in", 28],
  ],
};

test("31 Dec, 09:33 to 09:51: results come in while he talks, he answers something else, the next comes in; every one is heard, once", () => {
  const { log, missed, left } = call(MORNING);
  assert.deepEqual(missed, [], log.join("\n"));
  assert.equal(left, 0);
  const heard = log.filter((entry) => entry.startsWith("heard ") && !entry.startsWith("heard answer"));
  assert.deepEqual(heard, MORNING.results.map(([, , name]) => `heard ${name}`), "in the order they came");
  assert.equal(log.filter((entry) => entry.startsWith("lost")).length, 0);
});

test("the answer to his words comes before a result that waited", () => {
  const { log } = call({
    turns: [{ after: 1, talk: 4, answer: 3, plays: 5 }, { after: 0.5, talk: 5, answer: 4, plays: 5 }],
    results: [[0, 7, "one", 5]],
  });
  assert.deepEqual(log, ["held one", "heard answer 1", "heard answer 2", "heard one"]);
});

test("a result he had begun to hear and talked over never plays again by itself (31 Dec, three times in one call)", () => {
  const { log, missed } = call({
    turns: [{ after: 1, talk: 4, answer: 3, plays: 5 }, { after: 90, talk: 6, answer: 3, plays: 4 }],
    results: [[0, 4, "one", 12]],
    cuts: { one: 5 },
  });
  assert.deepEqual(log, ["held one", "heard answer 1", "cut one", "lost one", "heard answer 2"]);
  assert.deepEqual(missed, ["one"], "the chat marks it, the brain is told");
});

const part = (name, text = name) => ({ text, topic: undefined, switching: true, part: name });

test("only a cut in the first second is no hearing, and gets one more go", () => {
  const hold = new TopicHold();
  const falseStarts = [];
  while (hold.giveBack([part("a")], 400)) falseStarts.push(hold.next(false, 1e9 * (falseStarts.length + 1)).length);
  assert.deepEqual(falseStarts, Array(MAX_FALSE_STARTS).fill(1));
  assert.equal(new TopicHold().giveBack([part("b")], 1_000), false);
  assert.equal(new TopicHold().giveBack([part("b")], Number.POSITIVE_INFINITY), false);
});

test("what he cut plays before the results after it, and its later sentences stay with it", () => {
  const hold = new TopicHold();
  assert.equal(hold.hold(part("a", "a1"), false, 0), false);
  hold.hold(part("b"), true, 100);
  hold.pause();
  assert.equal(hold.hold(part("a", "a3"), true, 200), true);
  assert.equal(hold.giveBack([part("a", "a2")], 300), true);
  assert.deepEqual(hold.parts, ["a", "b"]);
  assert.deepEqual(hold.next(false, 10_000).map(({ text }) => text), ["a2", "a3"]);
});

test("what still comes of a result after his next words waits for the answer to them", () => {
  const hold = new TopicHold();
  assert.equal(hold.hold(part("a", "a1"), false, 0), false);
  hold.awaitAnswer(5_000);
  assert.equal(hold.hold(part("a", "a2"), false, 6_000), true);
  hold.answered();
  assert.deepEqual(hold.next(false, 20_000).map(({ text }) => text), ["a2"]);
});

test("what still comes of the result he was hearing goes before the next one", () => {
  const hold = new TopicHold();
  hold.hold(part("a", "a1"), false, 0);
  hold.hold(part("b", "b1"), true, 100);
  hold.awaitAnswer(5_000);
  hold.hold(part("a", "a2"), true, 6_000);
  hold.hold(part("a", "a3"), true, 6_100);
  assert.deepEqual(hold.parts, ["a", "b"]);
  hold.answered();
  assert.deepEqual(hold.next(false, 20_000).map(({ text }) => text), ["a2", "a3"]);
});

test("\"stop\" or \"not now\" turns held results away and says which; reading one in the chat does too", () => {
  const hold = new TopicHold();
  hold.hold(part("a"), true, 0);
  hold.hold(part("b"), true, 0);
  hold.hold(part("c"), true, 0);
  hold.drop("b");
  assert.deepEqual(hold.awaitAnswer(100, true), ["a", "c"]);
  assert.equal(hold.count, 0);
});

test("after a question he gets time to answer, but a result two answers went before waits no longer", () => {
  const hold = new TopicHold();
  hold.setPauses(QUESTION_PAUSE_MS, RESULT_PAUSE_MS);
  hold.hold(part("a"), true, 0);
  const answer = (at) => {
    hold.awaitAnswer(at);
    hold.answered();
    hold.said("Which one do you want?");
    hold.next(true, at + 100);
  };
  answer(1_000);
  assert.equal(hold.next(false, 1_100 + QUESTION_PAUSE_MS - 100).length, 0);
  answer(10_000);
  assert.equal(hold.next(false, 10_100 + 700).length, 1);
});

// What the brain is told.
const written = (state, id, ...texts) =>
  withWhole(texts.reduce((all, text) => withSentence(all, { id, reply: id.split("#")[0], text, at: 1 }), state), id.split("#")[0]);

test("a result counts as told only once all of it has played", () => {
  let state = written(NO_RESULTS, "r1#1", "Sarah: it works.", "Do you want it?");
  state = withHeard(state, [{ text: "Sarah: it works.", part: "r1#1" }]);
  assert.equal(state.results.length, 1);
  assert.deepEqual(heldLines(state, ["r1#1"]), [`result ${shortId("r1#1")}, only its start was heard: Sarah: it works. Do you want it? NOT heard from here on: Do you want it?`]);
  state = withHeard(state, [{ text: "Do you want it?", part: "r1#1" }]);
  assert.equal(state.results.length, 0);
});

test("one cut in the middle of its first sentence counts as begun: the brain doesn't tell it again as if it were new", () => {
  const state = results.withBegun(written(NO_RESULTS, "r1#1", "Sarah: one decision."), "r1#1");
  assert.match(takeUnheard(state, [], 1).lines[0], /^result \S+, only its start was heard: Sarah: one decision\./);
});

test("two results that end on the same words are never taken for each other", () => {
  let state = written(NO_RESULTS, "r1#1", "Sarah: one decision.", "Is that okay?");
  state = written(state, "r2#1", "Mira: a new time.", "Is that okay?");
  state = withHeard(state, [{ text: "Is that okay?" }]);
  assert.deepEqual(state.results.map(({ left }) => left.length), [2, 2], "an answer's question is no result's");
  state = withHeard(state, [{ text: "Mira: a new time.", part: "r2#1" }, { text: "Is that okay?", part: "r2#1" }]);
  assert.deepEqual(state.results.map(({ id }) => id), ["r1#1"]);
});

test("the message names every result that hasn't reached him, waiting or lost, and each lost one once", () => {
  let state = written(NO_RESULTS, "r1#1", "Sarah: one decision.");
  state = written(state, "r2#1", "Mira: done [really].");
  state = written(state, "r3#1", "The email is due today.");
  const first = takeUnheard(state, ["r1#1", "r2#1"], 1_000);
  const text = withCanvas("Okay, next.", first.lines, [], heldLines(first.state, ["r1#1", "r2#1"]));
  assert.ok(text.includes(`[unheard: the user has NOT heard result ${shortId("r3#1")} "The email is due today."]\n`), text);
  assert.ok(
    text.includes(`[held: 2 results the user has NOT heard yet, the app plays them at the next pause: result ${shortId("r1#1")} "Sarah: one decision." · result ${shortId("r2#1")} "Mira: done really."]\n`),
    text,
  );
  assert.equal(chatUserText(text), "Okay, next.", "the chat shows only his words");
  assert.deepEqual(takeUnheard(first.state, ["r1#1", "r2#1"], 1_000).lines, []);
  assert.equal(first.state.results.length, 3, "told to the brain is not heard: still marked in the chat");
});

test("after a hang-up the next message, typed too, names what was left", () => {
  const state = { ...written(NO_RESULTS, "r1#1", "Sarah: one decision."), tails: [{ line: "The rest of an answer.", at: 500 }] };
  assert.deepEqual(takeUnheard(state, null, 1_000).lines, ["The rest of an answer.", `result ${shortId("r1#1")}: Sarah: one decision.`]);
  assert.deepEqual(takeUnheard({ ...state, results: [] }, null, 500 + 2 * 3_600_000).lines, [], "an old answer's rest is no news");
});

test("nothing is left out without a word", () => {
  assert.equal(heldTag([]), "");
  assert.match(heldTag(Array.from({ length: 8 }, (_, i) => `result r${i}: text`)), /^\[held: 8 results .* · and 2 more\]\n$/);
  assert.deepEqual(unheardLines([["a"], ["b"], ["c"], ["d"], ["e"], ["f"]]), ["(2 more before these)", "c", "d", "e", "f"]);
  assert.equal(tagLine("Step two: open [it]."), '"Step two: open it."');
});

// Outdated results never play (Tim, 14 Dec and again 31 Dec), and only a given reason makes one outdated:
// from 14 to 31 Dec any newer answer did, and results that were still true were lost with the old ones.
/** A result written at `at` (minutes), as the engine takes it in. */
const waits = (state, id, minute, text, mark = {}) => {
  const reply = id.split("#")[0];
  const opened = withOpened(state, { id, reply, at: minute * 60_000, ...mark });
  if (opened.gone.includes(id)) return opened;
  return { ...opened, state: withWhole(withSentence(opened.state, { id, reply, text, at: minute * 60_000 }), reply) };
};
const ids = (state) => state.results.map(({ id }) => id);

test("a newer result of the same name replaces the waiting one; another one of the same person stays", () => {
  let { state } = waits(NO_RESULTS, "a#1", 1, "Mira: ready by 11:30.", { key: "ready-time" });
  ({ state } = waits(state, "b#1", 2, "Mira: the pictures are serverless.", { key: "pictures" }));
  ({ state } = waits(state, "c#1", 3, "Mira: a third thing without a name."));
  const newer = waits(state, "d#1", 4, "Mira: ready by 12:30.", { key: "ready-time" });
  assert.deepEqual(newer.gone, ["a#1"]);
  assert.deepEqual(ids(newer.state), ["b#1", "c#1", "d#1"]);
  // The older one arriving late doesn't push the newer out.
  assert.deepEqual(waits(newer.state, "late#1", 3.5, "Mira: ready by noon.", { key: "ready-time" }).gone, ["late#1"]);
  // One cut off and written again is the same result.
  assert.deepEqual(withOpened(newer.state, { id: "d#1", reply: "again", at: 5 * 60_000, key: "ready-time" }).gone, []);
});

test("a newer answer alone never makes a result outdated", () => {
  const { state } = waits(NO_RESULTS, "a#1", 1, "Sarah: one decision.", { key: "wait-half-second" });
  assert.deepEqual(withOutdated(state, { id: "answer", at: 9e9, names: outdatedNames("Good, Sarah: one decision was made elsewhere.") }).gone, []);
});

test("the brain says a result is settled: by its name, the name the tag shows, or its first words", () => {
  let { state } = waits(NO_RESULTS, "a#1", 1, "Sarah: may Kale wait half a second?", { key: "wait-half-second" });
  ({ state } = waits(state, "b#1", 2, "Mira: the next version, checked by noon."));
  ({ state } = waits(state, "c#1", 3, "Mira: the pictures are serverless."));
  const said = (text, at = 5 * 60_000, id = "x") => withOutdated(state, { id, at, names: outdatedNames(text) }).gone;
  assert.deepEqual(said("[outdated: wait-half-second] Okay, half a second it is."), ["a#1"]);
  assert.deepEqual(said("[outdated: Wait half second] ..."), ["a#1"]);
  assert.deepEqual(said(`[outdated: ${shortId("b#1")}]`), ["b#1"]);
  assert.deepEqual(said('[drop: "Mira: the next version"]'), ["b#1"]);
  assert.deepEqual(said('[outdated: "Mira: the next version, checked…"]'), ["b#1"]);
  assert.deepEqual(said(`[outdated: wait-half-second, ${shortId("c#1")}]`), ["a#1", "c#1"]);
  assert.deepEqual(said("[outdated: Mira:] [outdated: something-else]"), [], "a person's name fits several: nothing is dropped");
  assert.deepEqual(said("[outdated: wait-half-second]", 30_000), [], "written before the result: about an older one");
  assert.deepEqual(said("[outdated: wait-half-second]", 60_000, "a"), [], "never the result of the same reply");
});

test("first words that fit two results drop neither, and a comma in them splits nothing", () => {
  let { state } = waits(NO_RESULTS, "a#1", 1, "Sarah: the tests passed, the build is green.");
  ({ state } = waits(state, "b#1", 2, "Sarah: the tests passed on the phone."));
  const said = (name) => withOutdated(state, { id: "x", at: 9e9, names: [name] }).gone;
  assert.deepEqual(said("Sarah: the tests passed, the build is green."), ["a#1"]);
  assert.deepEqual(said("Sarah: the tests passed"), []);
  // The tag stays in the thread and is read again and again: once the first has played, it means the other no more.
  const tag = { id: "x", at: 9e9, names: ["Sarah: the tests passed"] };
  let read = withOutdated(state, tag).state;
  read = withHeard(read, [{ text: "Sarah: the tests passed, the build is green.", part: "a#1" }]);
  assert.deepEqual(withOutdated(read, tag).gone, []);
  assert.deepEqual(ids(read), ["b#1"]);
});

test("a word in quoted first words is never taken for another result's name", () => {
  let { state } = waits(NO_RESULTS, "a#1", 1, "Karel wrote back.", { key: "email" });
  ({ state } = waits(state, "b#1", 2, "Tom: three things are open, email, contract and shares."));
  const tag = { id: "x", at: 9e9, names: ['"Tom: three things are open, email, contract"'] };
  const first = withOutdated(state, tag);
  assert.deepEqual(first.gone, ["b#1"]);
  assert.deepEqual(withOutdated(first.state, tag).gone, []);
  assert.deepEqual(withOutdated(state, { ...tag, names: ["Tom: three things are open, email"] }).gone, ["b#1"]);
  assert.deepEqual(withOutdated(state, { ...tag, names: ["email, contract"] }).gone, ["a#1"], "unquoted single words are a list");
});

test("a reply written again never replaces the half it goes on from", () => {
  const { state } = waits(NO_RESULTS, "half#1", 1, "Mira: one. Two.", { key: "c" });
  const again = { id: "again#1", reply: "again", at: 120_000, key: "c" };
  assert.deepEqual(withOpened(state, again, ["half"]).gone, []);
  assert.deepEqual(withOpened(state, again).gone, ["half#1"], "a newer result of that name does");
});

test("a name works however it is written, and an older result is outdated also once the newer was heard", () => {
  let { state } = waits(NO_RESULTS, "a#1", 2, "Mira: ready by noon.", resultMarks("[new topic] [result: ready, time] x", false, 0).get(1));
  assert.match(tagLine(heldLines(state, ["a#1"])[0]), /^result ready-time "/);
  assert.deepEqual(withOutdated(state, { id: "x", at: 9e9, names: ["ready-time"] }).gone, ["a#1"]);
  state = withHeard(state, [{ text: "Mira: ready by noon.", part: "a#1" }]);
  assert.deepEqual(ids(state), []);
  assert.deepEqual(waits(state, "late#1", 1, "Mira: ready by eleven.", { key: "ready-time" }).gone, ["late#1"]);
  assert.deepEqual(ids(waits(state, "b#1", 3, "Mira: ready by one.", { key: "ready-time" }).state), ["b#1"]);
});

test("a result with a time goes once it has passed, and the brain is told", () => {
  const at = new Date(2026, 11, 31, 11, 5).getTime();
  const marks = resultMarks("[new topic] [result: call-karel until=11:30] Tom: call Karel before 11:30.", false, at);
  const until = new Date(2026, 11, 31, 11, 30).getTime();
  assert.deepEqual(marks.get(1), { key: "call-karel", until });
  const { state } = waits(NO_RESULTS, "a#1", at / 60_000, "Tom: call Karel before 11:30.", marks.get(1));
  assert.deepEqual(withExpired(state, until - 1).gone, []);
  const late = withExpired(state, until);
  assert.deepEqual(late.gone, ["a#1"]);
  assert.deepEqual(takeUnheard(late.state, [], until + 1).lines.map(tagLine), ['result call-karel, its time passed "Tom: call Karel before 11:30."']);
  const night = new Date(2026, 11, 31, 23, 50).getTime();
  assert.equal(resultMarks("[new topic] [result: x until=0:10] Hi.", false, night).get(1).until, night + 20 * 60_000);
  const morning = new Date(2026, 11, 31, 10, 0).getTime();
  assert.equal(resultMarks("[new topic] [result: x until=23:30] Hi.", false, morning).get(1).until, morning + 13.5 * 3_600_000, "tonight, not yesterday");
  assert.equal(resultMarks("[new topic] [result: x until=0:43] Hi.", false, morning).get(1).until, morning + (14 * 60 + 43) * 60_000, "the coming night");
  assert.equal(resultMarks("[new topic] [result: x until=9:58] Hi.", false, morning).get(1).until, morning - 2 * 60_000, "just passed");
});

test("each result of a reply has its own mark; none is shown, or said while still coming in", () => {
  const two = "[new topic] [result: one] Sarah: a. [new topic] [about: card] [result: two] Mira: b.";
  assert.deepEqual([...resultMarks(two, false, 0)], [[1, { key: "one" }], [2, { key: "two" }]]);
  assert.deepEqual([...resultMarks("[result: one] Sarah: a.", true, 0)], [[1, { key: "one" }]]);
  assert.equal(chatReplyText(hideResultTags("[outdated: one] [new topic] [result: two until=11:30] Mira: b.")), "Mira: b.");
  assert.equal("Okay. [outdated: one] Next.".replace(ANY_RESULT_TAG, " "), "Okay. Next.");
  assert.equal("Okay. [outdated: Mira: it is done. An".replace(OPEN_RESULT_TAG, ""), "Okay.");
});

// 1 Jan, 10:26 to 10:30: one name, three results, and "12:30" in each of them.
const A = [
  "Mira: Cleo's full version is now expected around 12:30 instead of 2, because it doesn't wait for the flashing fix anymore.",
  "Your decision stands, but it rests on something you should know.",
];
const B = ["Mira: Cleo's full version is expected around 12:30.", "And one correction you need before Cleo plays a game."];
const C = ["Mira: Cleo's full version is expected around 12:30, games included.", "You can also end any game yourself with Esc."];
const NAME = { key: "full-version-time" };
/** A result of several sentences arrives. */
const arrives = (state, id, minute, sentences) => {
  const reply = id.split("#")[0];
  const opened = withOpened(state, { id, reply, at: minute * 60_000, ...NAME });
  return withWhole(sentences.reduce((all, text) => withSentence(all, { id, reply, text, at: minute * 60_000, ...NAME }), opened.state), reply);
};
/** It plays: what is said of it, and the state once all of that was heard. */
const plays = (state, id, sentences, hears = sentences.length) => {
  const said = [];
  let lead = null;
  for (const sentence of sentences) {
    const news = withNews(state, id, sentence, lead);
    ({ lead, state } = news);
    if (news.text !== "") said.push(news.text);
  }
  return [said, withHeard(state, said.slice(0, hears).map((text) => ({ text, part: id })))];
};

test("1 Jan, 10:27 to 10:30: what he heard of a result is never said again by the next of its name", () => {
  let state = arrives(NO_RESULTS, "a#1", 1, A);
  let said;
  [said, state] = plays(state, "a#1", A);
  assert.deepEqual(said, A);
  state = arrives(state, "b#1", 2, B);
  [said, state] = plays(state, "b#1", B, 0); // he talks over its first words
  assert.deepEqual(said, ["Mira: And one correction you need before Cleo plays a game."]);
  state = withBegun(state, "b#1");
  const replaced = withOpened(state, { id: "c#1", reply: "c", at: 180_000, ...NAME });
  assert.deepEqual(replaced.gone, ["b#1"]);
  state = arrives(state, "c#1", 3, C);
  // The brain is told of both, though the third replaced the second before his next message.
  const told = takeHeard(state);
  assert.deepEqual(told.lines.map(isHeardLine), [true, true, true]);
  const text = withCanvas("Oh no, not this again.", [...takeUnheard(state, ["c#1"], 1).lines, ...told.lines], [], heldLines(told.state, ["c#1"]));
  assert.match(text, /\[held: 1 result the user has NOT heard yet, .*"Mira: Cleo's full version is expected around 12:30, games included\. .*"\. The user HAS heard these, never write them again: result full-version-time "Mira: .* instead of 2.*" · result full-version-time, only its first words "Mira: Cleo's full version is expected around 12:30\. And one correction you need before Cleo plays a game\." · result full-version-time, not said again "Mira: Cleo's full version is expected around 12:30\."\]\n/);
  assert.equal(chatUserText(text), "Oh no, not this again.");
  assert.deepEqual(takeHeard(told.state).lines, [], "each once");
  [said, state] = plays(told.state, "c#1", C);
  assert.deepEqual(said, ["Mira: games included.", "You can also end any game yourself with Esc."]);
  // Once the newest was heard, the time is still known.
  state = arrives(state, "d#1", 4, [B[0]]);
  [said, state] = plays(state, "d#1", [B[0]]);
  assert.deepEqual(said, []);
  assert.equal(state.results.length, 0, "nothing left to hear: no mark");
});

test("whatever isn't plainly the same is news", () => {
  const heard = ["Mira: the full version is expected around 12:30 instead of 2, because it doesn't wait.", "The build is done except for iOS.", "The tests pass if the cache is cold.", "Android: the build is ready.", "The release is today.", "It is not the sounds.", "It costs $500 a month.", "It changed by +5 degrees.", "We ship at 2 so long as the test passes.", "It goes out today and only to staff.", "The score changed by - 5 points.", "Does it go out at noon today?", "Mira: the release goes out today?", "It did not fail because of the cache.", "It goes out tonight instead of tomorrow, but only to staff.", "It didn't stop instead of failing."];
  const same = (text) => assert.equal(newsIn(text, heard).news, "", text);
  const news = (text) => assert.equal(newsIn(text, heard).news, text, text);
  same("Mira: the full version is still expected around 12:30.");
  for (const text of [
    "Mira: the full version is expected around 2.",
    "Mira: the full version is expected around 1:30.",
    "Mira: the full version isn't expected around 12:30.",
    "Mira: the full version is not expected around 12:30.",
    "The build is done.",
    "The tests pass.",
    "Is the full version expected around 12:30?",
    "Mira: the full version is expected around 12:30, if the check passes.",
    "All good.",
    "iPhone: the build is ready.",
    "Not true: the release is today.",
    "It is not just the sounds.",
    "It costs €500 a month.",
    "It changed by -5 degrees.",
    "We ship at 2.",
    "It goes out today.",
    "The score changed by + 5 points.",
    "Mira: the release goes out today.",
    "It did not fail.",
    "It goes out tonight.",
    "It didn't stop.",
    "Mira: the full version is expected around 12:30, pending the check.",
  ]) news(text);
  assert.equal(newsIn("Mira: the full version is expected around 12:30, and games are in.", heard).news, "Mira: and games are in.");
  assert.equal(newsIn(A[0], []).news, A[0]);
});

test("something that changed back is news again", () => {
  let state = NO_RESULTS;
  let said;
  for (const [id, minute, text, expected] of [
    ["a#1", 1, "Tom: the server is up again.", ["Tom: the server is up again."]],
    ["b#1", 2, "Tom: the server is down.", ["Tom: the server is down."]],
    ["c#1", 3, "Tom: the server is up again.", ["Tom: the server is up again."]],
  ]) {
    state = arrives(state, id, minute, [text]);
    [said, state] = plays(state, id, [text]);
    assert.deepEqual(said, expected);
  }
});

test("changed while he heard only its start, or read it: the old fact is news again; other news in between leaves it known", () => {
  const between = (act) => {
    let state = arrives(NO_RESULTS, "a#1", 1, [B[0]]);
    [, state] = plays(state, "a#1", [B[0]]);
    state = act(state);
    state = arrives(state, "z#1", 9, [B[0]]);
    return plays(state, "z#1", [B[0]])[0];
  };
  const two = ["Mira: Cleo's full version is expected around 2, because the fix takes longer."];
  assert.deepEqual(between((state) => withBegun(plays(arrives(state, "b#1", 2, two), "b#1", two, 0)[1], "b#1")), [B[0]], "he cut it after \"2\"");
  assert.deepEqual(between((state) => withHeard(state, [{ text: "Cleo's version slipped, it comes later." }])), [B[0]], "an answer said so");
  assert.deepEqual(between((state) => withRead(arrives(state, "b#1", 2, two), "b").state), [B[0]], "he read it in the chat");
  assert.deepEqual(between((state) => plays(arrives(state, "b#1", 2, ["Mira: the sounds are in."]), "b#1", ["Mira: the sounds are in."])[1]), []);
  assert.equal(withNews(plays(arrives(NO_RESULTS, "a#1", 1, [B[0]]), "a#1", [B[0]])[1], "a#1", B[0]).text, B[0]);
});

test("streamed sentence by sentence, what he knows is still left out", () => {
  let state = arrives(NO_RESULTS, "a#1", 1, [B[0]]);
  [, state] = plays(state, "a#1", [B[0]]);
  state = withOpened(state, { id: "b#1", reply: "b", at: 120_000, ...NAME }).state;
  let said;
  [said, state] = plays(withSentence(state, { id: "b#1", reply: "b", text: "Mira: the sounds are in.", at: 120_000, ...NAME }), "b#1", ["Mira: the sounds are in."]);
  assert.equal(withNews(state, "b#1", B[0]).text, "");
});

test("the brain is never told he heard more than he did, and of every one sooner or later", () => {
  const long = ["Mira: the build is green.", "The child must not play before the fix."];
  let state = withBegun(plays(arrives(NO_RESULTS, "a#1", 1, long), "a#1", long, 0)[1], "a#1");
  state = arrives(state, "b#1", 2, ["Mira: it is out."]);
  const [line] = takeHeard(state).lines;
  assert.ok(line.startsWith("heard result full-version-time, only its first words: "), line);
  state = withBegun(plays(arrives(NO_RESULTS, "a#1", 1, long), "a#1", long, 1)[1], "a#1");
  state = arrives(state, "b#1", 2, ["Mira: it is out."]);
  assert.equal(takeHeard(state).lines[0], "heard result full-version-time, only up to here: Mira: the build is green.", "nothing of the sentence he cut");
  state = NO_RESULTS;
  for (let i = 0; i < 8; i += 1) {
    const text = `Tom: number ${i} is done.`;
    state = withOpened(state, { id: `n${i}#1`, reply: `n${i}`, at: i }).state;
    state = withWhole(withSentence(state, { id: `n${i}#1`, reply: `n${i}`, text, at: i }), `n${i}`);
    state = withHeard(state, [{ text, part: `n${i}#1` }]);
  }
  const first = takeHeard(state);
  const second = takeHeard(first.state);
  assert.deepEqual([first.lines.length, second.lines.length, takeHeard(second.state).lines.length], [6, 2, 0]);
  // Fifteen sentences left out: each is named, if not in this message, in the next.
  const jobs = Array.from({ length: 15 }, (_, i) => `Mira: step ${i} of the job is green.`);
  state = withKnownAll(jobs);
  const names = [];
  for (let i = 0; i < 4; i += 1) {
    const taken = takeHeard(state);
    names.push(...taken.lines.filter((line) => line.includes("not said again")));
    state = taken.state;
  }
  assert.equal(names.length, 15);
});

/** A result of these sentences was heard, and comes again. */
function withKnownAll(sentences) {
  const at = Date.now();
  const heard = { "full-version-time": sentences.map((text) => ({ part: "old#1", text, at })) };
  const state = arrives({ ...NO_RESULTS, heard }, "new#1", 5, sentences);
  const [said, next] = plays(state, "new#1", sentences);
  assert.deepEqual(said, []);
  return next;
}

test("the time changed in between, wherever that was said: the old one is news again", () => {
  const changes = [
    ["a later sentence of the same result", ["Mira: Cleo's full version is expected around 12:30.", "Correction: it slipped to 2."], NAME],
    ["a newer one that first repeats it", ["Mira: Cleo's full version is expected around 12:30.", "No, it is at 2 now."], NAME],
    ["a result of another name", ["Tom: it is 2 after all."], { key: "other" }],
    ["a result without a name", ["Tom: it is at two after all."], {}],
  ];
  for (const [what, sentences, mark] of changes) {
    let state = arrives(NO_RESULTS, "a#1", 1, [B[0]]);
    [, state] = plays(state, "a#1", [B[0]]);
    state = withOpened(state, { id: "b#1", reply: "b", at: 120_000, ...mark }).state;
    state = withWhole(sentences.reduce((all, text) => withSentence(all, { id: "b#1", reply: "b", text, at: 120_000, ...mark }), state), "b");
    [, state] = plays(state, "b#1", sentences);
    state = arrives(state, "c#1", 3, [B[0]]);
    assert.deepEqual(plays(state, "c#1", [B[0]])[0], [B[0]], what);
  }
  let state = arrives(NO_RESULTS, "a#1", 1, [B[0]]);
  [, state] = plays(state, "a#1", [B[0]]);
  state = arrives(withHeard(state, [{ text: "No, it is at 2 now." }]), "c#1", 3, [B[0]]);
  assert.deepEqual(plays(state, "c#1", [B[0]])[0], [B[0]], "a short answer");
});

test("1 Jan as it was written: the whole first result and the answer after it leave 12:30 known", () => {
  const whole = [A[0], "Your decision stands, but it rests on something you should know.", "Saying yes to sensitive eyes at the start doesn't switch flashing off.", "It only ends a game that flashes, after up to four flashes.", "And with a no, the worst we measured was five flashes in one second, in a test game made to flash on purpose.", "The fix brings that down to three, and it goes in later today.", "Next would be number three, the wrong facts. Ready?"];
  let state = arrives(NO_RESULTS, "a#1", 1, whole);
  [, state] = plays(state, "a#1", whole);
  state = withHeard(state, [{ text: "The flashing check is just code that counts dark-to-bright jumps while a game runs, and the real slowness is testing it in browsers." }]);
  state = arrives(state, "b#1", 2, B);
  let said;
  [said, state] = plays(state, "b#1", B, 0);
  assert.deepEqual(said, ["Mira: And one correction you need before Cleo plays a game."]);
  state = arrives(withBegun(state, "b#1"), "c#1", 3, C);
  assert.deepEqual(plays(state, "c#1", C)[0], ["Mira: games included.", "You can also end any game yourself with Esc."]);
});

test("results of other names, and without one, are said as they are", () => {
  let state = arrives(NO_RESULTS, "a#1", 1, [B[0]]);
  [, state] = plays(state, "a#1", [B[0]]);
  const opened = withOpened(state, { id: "x#1", reply: "x", at: 2, key: "other" }).state;
  assert.equal(withNews(withSentence(opened, { id: "x#1", reply: "x", text: B[0], at: 2, key: "other" }), "x#1", B[0]).text, B[0]);
  assert.equal(withNews(withSentence(state, { id: "y#1", reply: "y", text: B[0], at: 2 }), "y#1", B[0]).text, B[0]);
});
