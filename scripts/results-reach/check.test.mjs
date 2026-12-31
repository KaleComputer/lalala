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
  assert.deepEqual(heldLines(state, ["r1#1"]), ["result, only its start was heard: Sarah: it works. Do you want it?"]);
  state = withHeard(state, [{ text: "Do you want it?", part: "r1#1" }]);
  assert.equal(state.results.length, 0);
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
  assert.ok(text.includes('[unheard: the user has NOT heard result "The email is due today."]\n'), text);
  assert.ok(
    text.includes('[held: 2 results the user has NOT heard yet, the app plays them at the next pause: result "Sarah: one decision." · result "Mira: done really."]\n'),
    text,
  );
  assert.equal(chatUserText(text), "Okay, next.", "the chat shows only his words");
  assert.deepEqual(takeUnheard(first.state, ["r1#1", "r2#1"], 1_000).lines, []);
  assert.equal(first.state.results.length, 3, "told to the brain is not heard: still marked in the chat");
});

test("after a hang-up the next message, typed too, names what was left", () => {
  const state = { ...written(NO_RESULTS, "r1#1", "Sarah: one decision."), tails: [{ line: "The rest of an answer.", at: 500 }] };
  assert.deepEqual(takeUnheard(state, null, 1_000).lines, ["The rest of an answer.", "result: Sarah: one decision."]);
  assert.deepEqual(takeUnheard({ ...state, results: [] }, null, 500 + 2 * 3_600_000).lines, [], "an old answer's rest is no news");
});

test("nothing is left out without a word", () => {
  assert.equal(heldTag([]), "");
  assert.match(heldTag(Array.from({ length: 8 }, (_, i) => `result: r${i}`)), /^\[held: 8 results .* · and 2 more\]\n$/);
  assert.deepEqual(unheardLines([["a"], ["b"], ["c"], ["d"], ["e"], ["f"]]), ["(2 more before these)", "c", "d", "e", "f"]);
  assert.equal(tagLine("Step two: open [it]."), '"Step two: open it."');
});
