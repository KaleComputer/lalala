// Results from outside in a call. None plays by itself, at no pause and however long it waits (Tim, 1 Jan: "We
// are talking about one topic … I cannot switch to another one … not automatically"): it waits in the chat and
// as a number, and plays when he asks, taps, or the brain's reply brings it on. None is lost (31 Dec: "you did
// not tell me"), none is said twice (1 Jan: "I heard this update"), and the brain knows which is which.
// Run: node --experimental-strip-types --no-warnings --test scripts/results-reach/check.test.mjs
import "../v3/resolve.mjs";

import assert from "node:assert/strict";
import { test } from "node:test";

const { FALSE_START_MS, TOPIC_GAP_MS, TopicHold, unheardLines } = await import("../../src/voice/topicHold.ts");
const results = await import("../../src/voice/results.ts");
const { heldTag, tagLine, takeUnheard, heldLines, withHeard, withSentence, withWhole, NO_RESULTS } = results;
const { ANY_RESULT_TAG, hideResultTags, OPEN_RESULT_TAG, outdatedNames, resultMarks, withExpired, withOpened, withOutdated } = results;
const { shortId } = await import("../../src/voice/inbox/capture.ts");
const { chatReplyText } = await import("../../src/voice/chatText.ts");
const { newsIn } = await import("../../src/voice/heardNews.ts");
const { isHeardLine, takeHeard, withBegun, withNews, withRead } = results;
const { withCanvas } = await import("../../src/voice/brief.ts");
const { chatUserText } = await import("../../src/voice/chatText.ts");

const part = (name, text = name) => ({ text, topic: undefined, switching: true, part: name });
const MINUTE = 60_000;
/** Every frame from `from` to `to`: what starts to play, with when. */
const frames = (hold, from, to, busy = () => false) => {
  const out = [];
  for (let now = from; now <= to; now += 100) for (const { text } of hold.next(busy(now), now)) out.push([text, now]);
  return out;
};

test("no pause plays a result: while he talks, after the answer, after a minute, after an hour", () => {
  const hold = new TopicHold();
  hold.next(true, 0); // he talks
  assert.equal(hold.hold(part("sarah")), true);
  hold.awaitAnswer(5_000);
  assert.equal(hold.hold(part("mira")), true);
  hold.answered();
  assert.deepEqual(frames(hold, 6_000, 20_000, (now) => now < 12_000), [], "after the answer");
  assert.deepEqual(frames(hold, 20_000, 20_000 + MINUTE), [], "a minute of silence");
  assert.deepEqual(hold.next(false, 60 * MINUTE), []);
  assert.deepEqual(hold.parts, ["sarah", "mira"]);
  const quiet = new TopicHold();
  assert.equal(quiet.hold(part("a")), true, "also one that comes into silence");
});

test("he asks: one plays, the others wait for the next time he asks", () => {
  const hold = new TopicHold();
  for (const name of ["a", "b", "c"]) hold.hold(part(name));
  hold.next(true, 0);
  hold.want();
  assert.deepEqual(frames(hold, 100, 5 * MINUTE), [["a", TOPIC_GAP_MS]]);
  hold.want("c"); // a tap on that one
  assert.deepEqual(frames(hold, 6 * MINUTE, 9 * MINUTE).map(([text]) => text), ["c"]);
  // Asked in more words: after the answer to them.
  hold.awaitAnswer(10 * MINUTE, false, true);
  assert.deepEqual(frames(hold, 10 * MINUTE, 10 * MINUTE + 5_000), []);
  hold.answered();
  assert.deepEqual(frames(hold, 10 * MINUTE + 5_100, 12 * MINUTE).map(([text]) => text), ["b"]);
  hold.want();
  hold.hold(part("d"));
  assert.deepEqual(frames(hold, 13 * MINUTE, 14 * MINUTE).map(([text]) => text), ["d"]);
});

test("an ask for nothing isn't kept for a result that comes later", () => {
  const hold = new TopicHold();
  hold.want();
  hold.next(false, 1_000);
  hold.hold(part("later"));
  assert.deepEqual(frames(hold, 2_000, 2 * MINUTE), []);
});

test("his next words take back what was asked for before it played", () => {
  const hold = new TopicHold();
  hold.hold(part("a"));
  hold.want("a", false);
  hold.awaitAnswer(1_000);
  hold.answered();
  assert.deepEqual(frames(hold, 1_100, 2 * MINUTE), []);
  assert.equal(hold.count, 1);
});

test("an \"okay\" takes back nothing he asked for; what he knew already makes room for the next", () => {
  const hold = new TopicHold();
  for (const name of ["a", "b", "c"]) hold.hold(part(name));
  hold.want("b");
  hold.next(true, 0); // an answer still plays
  hold.awaitAnswer(1_000, false, false, true);
  assert.deepEqual(frames(hold, 1_100, MINUTE).map(([text]) => text), ["b"]);
  hold.want();
  assert.equal(hold.next(false, 2 * MINUTE)[0].text, "a");
  hold.another(); // all of "a" was known
  assert.equal(hold.next(false, 3 * MINUTE)[0].text, "c");
  hold.hold(part("d"));
  hold.hold(part("e"));
  hold.want("d");
  hold.next(false, 4 * MINUTE);
  hold.another();
  assert.deepEqual(frames(hold, 5 * MINUTE, 6 * MINUTE), [], "asked for that one, he gets no other");
});

test("a noise doesn't stop the one he asked for; his words do", () => {
  const begin = () => {
    const hold = new TopicHold();
    hold.hold(part("a", "a1"));
    hold.hold(part("b"));
    hold.want();
    hold.next(false, 1_000);
    hold.pause(true);
    assert.equal(hold.hold(part("a", "a2")), true);
    return hold;
  };
  assert.deepEqual(frames(begin(), 2_000, MINUTE).map(([text]) => text), ["a2"]);
  const hold = begin();
  hold.awaitAnswer(2_000);
  hold.answered();
  assert.deepEqual(frames(hold, 2_100, MINUTE), []);
});

test("one he had begun to hear never comes back; cut in its first second it waits again, for him to ask", () => {
  const hold = new TopicHold();
  assert.equal(hold.giveBack([part("a")], FALSE_START_MS), false);
  assert.equal(hold.giveBack([part("a")], Number.POSITIVE_INFINITY), false);
  assert.equal(hold.giveBack([part("a")], 400), true);
  assert.deepEqual(frames(hold, 0, 5 * MINUTE), []);
  hold.want();
  assert.equal(hold.next(false, 6 * MINUTE).length, 1);
});

test("the rest of the one that plays follows it; after his words it waits, before the others", () => {
  const hold = new TopicHold();
  hold.hold(part("a", "a1"));
  hold.hold(part("b", "b1"));
  hold.want();
  assert.deepEqual(hold.next(false, 1_000).map(({ text }) => text), ["a1"]);
  assert.equal(hold.hold(part("a", "a2")), false);
  hold.awaitAnswer(5_000);
  assert.equal(hold.hold(part("a", "a3")), true);
  hold.hold(part("a", "a4"));
  assert.deepEqual(hold.parts, ["a", "b"]);
  hold.want();
  assert.deepEqual(hold.next(false, 9_000).map(({ text }) => text), ["a3", "a4"]);
});

test("\"stop\" or \"not now\" turns waiting results away and says which; dropping one does too", () => {
  const hold = new TopicHold();
  for (const name of ["a", "b", "c"]) hold.hold(part(name));
  hold.drop("b");
  assert.deepEqual(hold.awaitAnswer(100, true), ["a", "c"]);
  assert.equal(hold.count, 0);
});

test("the brain's reply brings one on by name or first words, each tag once, never while it is written", () => {
  const { noteResult, noteWaiting, openResult, takePlays, waitingCount, waitingPart } = results;
  const at = Date.parse("2027-01-01T10:00:00Z");
  for (const [id, key, text] of [["r1#1", "voices", "Peter: the voices are ready."], ["r2#1", undefined, "Sarah: the rules are on their card."]]) {
    openResult(id, id.split("#")[0], at, key === undefined ? {} : { key });
    noteResult(id, id.split("#")[0], text, at, key === undefined ? {} : { key });
  }
  noteWaiting(["r1#1", "r2#1"]);
  assert.equal(waitingCount(), 2);
  assert.equal(waitingPart("r2"), "r2#1");
  const reply = (id, text, streaming = false) => ({ item: { id, type: "assistant_message", text, streaming, startedAt: "2027-01-01T10:05:00Z", updatedAt: "2027-01-01T10:05:00Z" } });
  assert.deepEqual(takePlays([reply("x", "Sure. [play: voices]", true)], at), []);
  assert.deepEqual(takePlays([reply("x", "Sure. [play: voices]")], at), ["r1#1"]);
  assert.deepEqual(takePlays([reply("x", "Sure. [play: voices]")], at), [], "read again");
  assert.deepEqual(takePlays([reply("y", '[play: "Sarah: the rules"]'), reply("z", "[play]"), reply("w", "[play: something else]")], at), ["r2#1", null]);
  assert.deepEqual(takePlays([reply("old", "[play]")], at + 3_600_000), [], "from before this call");
  // Something that can't wait: the tag in the result itself means that one.
  assert.deepEqual(takePlays([{ item: { ...reply("r2", "[new topic] [play] Sarah: the rules are on their card.").item } }], at), ["r2#1"]);
  // What is left at the end of a call waits in the next one.
  assert.deepEqual(results.leftOver(at + 60_000).map(({ id }) => id), ["r1#1", "r2#1"]);
  assert.deepEqual(results.leftOver(at + 13 * 3_600_000), []);
  noteWaiting([]);
  assert.equal(chatReplyText(hideResultTags("Sure. [play: voices]")), "Sure.");
  assert.equal("Sure. [play] ".replace(ANY_RESULT_TAG, " ").trim(), "Sure.");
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
    text.includes(`[held: 2 results the user has NOT heard yet, in silence until they ask or your play tag: result ${shortId("r1#1")} "Sarah: one decision." · result ${shortId("r2#1")} "Mira: done really."]\n`),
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
