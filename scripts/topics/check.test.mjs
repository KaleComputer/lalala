// Topics (docs/topics.md): the brain's `[topic …]` tags, numbers, done/drop, the Done fold at a
// call's end, 14 days there, results from linked threads attaching themselves, heard marks, and
// that no topic tag is ever spoken or shown.
// Run: node scripts/topics/run.mjs (or node --experimental-strip-types --test scripts/topics/check.test.mjs)
import assert from "node:assert/strict";
import { test } from "node:test";

import { chatReplyText, chatUserText } from "../../src/voice/chatText.ts";
import { speakableText } from "../../src/voice/speechText.ts";
import { captureInbox } from "../../src/voice/inbox/capture.ts";
import {
  ANY_TOPIC_TAG,
  applyTopicChange,
  emptyTopics,
  lowestFreeNumber,
  parseTopicChange,
  parseTopicTags,
  parseTopics,
  stripTopicTags,
  syncTopics,
  topicsLine,
  topicView,
  topicsLineToSend,
  wordsNameTopics,
} from "../../src/voice/topics/model.ts";

const T0 = new Date("2026-12-09T10:00:00.000Z");
const at = (minutes) => new Date(T0.getTime() + minutes * 60_000);
const fresh = () => emptyTopics(T0);
const tags = (store, text, minutes = 1) => applyTopicChange(store, { tags: text }, at(minutes));
const byId = (store, id) => store.topics.find((topic) => topic.id === id);

test("a tag creates a topic; the same id again changes only the fields it gives", () => {
  let store = tags(
    fresh(),
    'On it. [topic id="stt-accuracy" title="Speech-to-text accuracy" state=working waiting="a worker" summary="Second model is being tested" context="lalala repo, browserSpeech"]',
  );
  const made = byId(store, "stt-accuracy");
  assert.equal(made.n, 1);
  assert.equal(made.title, "Speech-to-text accuracy");
  assert.equal(made.state, "working");
  assert.equal(made.waitingOn, "a worker");
  assert.equal(made.summary, "Second model is being tested");
  assert.equal(made.context, "lalala repo, browserSpeech");
  assert.equal(made.history[0].kind, "created");

  store = tags(store, '[topic id="stt-accuracy" state=waiting-you waiting="you: pick a model" summary="Model B wins by 4 points"]', 5);
  const next = byId(store, "stt-accuracy");
  assert.equal(next.n, 1);
  assert.equal(next.title, "Speech-to-text accuracy", "title untouched");
  assert.equal(next.context, "lalala repo, browserSpeech", "context untouched");
  assert.equal(next.state, "waiting-you");
  assert.equal(next.waitingOn, "you: pick a model");
  assert.equal(next.summary, "Model B wins by 4 points");
  assert.equal(next.updatedAt, at(5).toISOString());
  assert.ok(next.history.some((entry) => entry.kind === "state" && entry.text === "waiting-you"));
  assert.equal(store.topics.length, 1);

  // A new id with the title of one in play is that one.
  store = tags(store, '[topic id="stt" title="speech-to-text accuracy" summary="Same thing"]', 6);
  assert.equal(store.topics.length, 1);
  assert.equal(byId(store, "stt-accuracy").summary, "Same thing");
});

test("numbers: the lowest free one, kept until the topic goes to the Done fold", () => {
  let store = fresh();
  for (const id of ["a", "b", "c"]) store = tags(store, `[topic id="${id}" title="${id}"]`);
  assert.deepEqual(store.topics.map((topic) => topic.n), [1, 2, 3]);
  store = tags(store, '[topic done id="b"]', 2);
  // Closed but not yet in the fold: 2 is still taken.
  store = tags(store, '[topic id="d" title="d"]', 3);
  assert.equal(byId(store, "d").n, 4);
  store = applyTopicChange(store, { call: "end" }, at(4));
  assert.ok(byId(store, "b").archivedAt);
  store = tags(store, '[topic id="e" title="e"]', 5);
  assert.equal(byId(store, "e").n, 2, "2 is free once b is in the fold");
  assert.equal(byId(store, "c").n, 3, "the rest keep theirs");
  assert.equal(lowestFreeNumber([{ n: 1, archivedAt: null }, { n: 3, archivedAt: null }]), 2);
});

test("done and drop: closed in their group until the call ends, then in the Done fold", () => {
  let store = fresh();
  store = tags(store, '[topic id="voice" title="Pick a voice" state=waiting-you] [topic id="battery" title="Battery"]');
  store = tags(store, '[topic done id="voice"] [topic drop id="battery"]', 2);
  assert.equal(byId(store, "voice").state, "done");
  assert.equal(byId(store, "battery").state, "dropped");
  let view = topicView(store, at(3));
  assert.deepEqual(view.groups.map((group) => group.group), ["you", "open"], "still in their groups");
  assert.equal(view.open, 0);
  assert.equal(view.fold.length, 0);
  // The card's buttons do the same.
  store = tags(store, '[topic id="x" title="X"]', 3);
  store = applyTopicChange(store, { done: "x" }, at(4));
  assert.equal(byId(store, "x").state, "done");
  // The call ends: all three to the fold.
  store = applyTopicChange(store, { call: "end" }, at(10));
  view = topicView(store, at(11));
  assert.equal(view.groups.length, 0);
  assert.equal(view.fold.length, 3);
  // A done topic tagged again comes back with a number.
  store = tags(store, '[topic id="voice" summary="Actually, one more test"]', 20);
  assert.equal(byId(store, "voice").archivedAt, null);
  assert.equal(byId(store, "voice").state, "waiting-you");
  assert.equal(byId(store, "voice").n, 1);
  // state=done in an upsert closes too.
  store = tags(store, '[topic id="voice" state=done]', 21);
  assert.equal(byId(store, "voice").state, "done");
});

test("a missed call end is swept at the next call start", () => {
  let store = tags(fresh(), '[topic id="a" title="A"] [topic id="b" title="B"]');
  store = tags(store, '[topic done id="a"]', 2);
  store = applyTopicChange(store, { call: "start" }, at(60));
  assert.ok(byId(store, "a").archivedAt);
  assert.equal(byId(store, "b").archivedAt, null);
});

test("the Done fold keeps topics 14 days, then they are deleted", () => {
  let store = tags(fresh(), '[topic id="old" title="Old"] [topic id="live" title="Live"]');
  store = tags(store, '[topic done id="old"]', 2);
  store = applyTopicChange(store, { call: "end" }, at(3));
  store = applyTopicChange(store, { heard: [] }, at(3 + 13 * 24 * 60));
  assert.ok(byId(store, "old"), "13 days: still in the fold");
  store = applyTopicChange(store, { heard: [] }, at(3 + 14 * 24 * 60 + 1));
  assert.equal(byId(store, "old"), undefined, "14 days: gone");
  assert.ok(byId(store, "live"), "topics in play never expire");
});

test("[new topic] is never a topic tag, nor are [topics: …] or a bare [topic]", () => {
  assert.deepEqual(parseTopicTags("[new topic] Beta lead: the build passed."), []);
  assert.deepEqual(parseTopicTags("[topics: 2 open · 1 a open]"), []);
  assert.deepEqual(parseTopicTags("[topic]"), []);
  assert.deepEqual(parseTopicTags('[topic title="no id"]'), []);
  const store = tags(fresh(), "[new topic] [about: todo] Lead: done.");
  assert.equal(store.topics.length, 0);
  assert.equal("[new topic] x".replace(ANY_TOPIC_TAG, " "), "[new topic] x");
  assert.deepEqual(parseTopicTags('[topic done id="a"] [topic drop id=b]'), [
    { kind: "done", id: "a" },
    { kind: "drop", id: "b" },
  ]);
});

test("[topic …] tags are never spoken and never shown in the chat", () => {
  const reply =
    'Sure, a worker is on it. [topic id="stt" title="STT" state=working summary="testing" thread="t-1"] [topic done id="old"]';
  assert.equal(speakableText(reply), "Sure, a worker is on it.");
  assert.equal(chatReplyText(reply), "Sure, a worker is on it.");
  assert.equal(stripTopicTags(reply).trim(), "Sure, a worker is on it.");
  assert.equal(speakableText('... [topic id="x" thread="abc"]'), "");
  // `[new topic]` is still the chat's to hide, as before.
  assert.equal(chatReplyText("[new topic] Lead: shipped."), "Lead: shipped.");
  // The page's own line before the canvas tag never shows in the user's message.
  assert.equal(chatUserText('what about 3\n\n[topics: 2 open · 3 voice "Voice" waiting you]\n[canvas: Main (id m) · follow off · delegates: x]'), "what about 3");
});

test("the brain's line: full on a call's first message, short after, in group order", () => {
  let store = tags(fresh(), '[topic id="stt" title="STT" state=working waiting="a worker" summary="testing"]');
  store = tags(store, '[topic id="voice" title="Pick a voice" state=waiting-you summary="B is warmer"]', 2);
  store = tags(store, '[topic id="battery" title="Battery"]', 3);
  const full = topicsLine(store, true, at(10));
  assert.match(full, /^\[topics: 3 open · 2 voice "Pick a voice" waiting you: B is warmer · 1 stt "STT" working \(a worker\): testing · 3 battery "Battery" open\]\n$/);
  assert.equal(topicsLine(store, false, at(10)), "[topics: 3 open · 2 voice you · 1 stt working · 3 battery open]\n");
  // A day later, an untouched open topic is quiet.
  assert.match(topicsLine(store, true, at(3 + 25 * 60)), /3 battery "Battery" quiet 1d/);
  assert.equal(topicsLine(fresh(), true), "");
});

test("replies' tags apply once, in order, only from after the store began", () => {
  const store = fresh();
  const replies = [
    { id: "r0", text: '[topic id="before" title="Before"]', at: at(-5).toISOString() },
    { id: "r1", text: 'Okay. [topic id="a" title="A" state=working]', at: at(1).toISOString() },
    { id: "r2", text: '[topic id="a" state=waiting-you]', at: at(2).toISOString() },
  ];
  const once = syncTopics(store, replies, { items: [] }, at(3));
  assert.equal(byId(once, "before"), undefined);
  assert.equal(byId(once, "a").state, "waiting-you");
  assert.deepEqual(once.applied, ["r1", "r2"]);
  // The user marks it done; the same replies again change nothing.
  const done = applyTopicChange(once, { done: "a" }, at(4));
  assert.equal(syncTopics(done, replies, { items: [] }, at(5)), done);
});

// --- C2: results attach themselves --------------------------------------------------------

const row = (item) => ({ item: { parentItemId: null, streaming: false, startedAt: null, text: "", ...item } });
const context = { titleOf: (id) => (id === "worker-1" ? "Voice test worker" : null), linkOf: () => null };

test("a result from a linked thread attaches to its topic and turns its new dot on, until heard", () => {
  let store = tags(fresh(), '[topic id="voice" title="Pick a voice" state=working thread="worker-1"]', 1);
  const before = byId(store, "voice").updatedAt;
  // The worker's task ends: the inbox takes it in before the brain has said a word.
  let inbox = captureInbox(
    { items: [], digestAt: null },
    [
      row({
        id: "n1",
        type: "notification",
        updatedAt: at(30).toISOString(),
        runId: "run-1",
        trigger: { kind: "delegated", threadId: "worker-1", outcome: "completed", lead: "B wins the listening test" },
      }),
    ],
    context,
  );
  assert.equal(inbox.items.length, 1);
  store = syncTopics(store, [], inbox, at(30));
  const topic = byId(store, "voice");
  assert.notEqual(topic.updatedAt, before);
  assert.equal(topic.updatedAt, at(30).toISOString());
  assert.equal(topic.summary, "B wins the listening test");
  assert.equal(topic.new, true);
  assert.deepEqual(topic.inbox, [inbox.items[0].id]);
  assert.equal(topic.history.at(-1).kind, "result");
  assert.match(topic.history.at(-1).text, /^Voice test worker: B wins the listening test/);
  assert.equal(topicView(store, at(31)).groups[0].group, "new");
  assert.equal(topicView(store, at(31)).counts.new, 1);

  // The brain's reply about it finishes: the fuller summary follows.
  const reply = row({ id: "a1", type: "assistant_message", text: "[new topic] Voice worker: B sounds warmer to kids.", updatedAt: at(31).toISOString(), runId: "run-1" });
  inbox = captureInbox(inbox, [row({ id: "n1", type: "notification", updatedAt: at(30).toISOString(), runId: "run-1", trigger: { kind: "delegated", threadId: "worker-1", outcome: "completed", lead: "B wins the listening test" } }), reply], context);
  store = syncTopics(store, [], inbox, at(31));
  assert.equal(byId(store, "voice").summary, "Voice worker: B sounds warmer to kids.");
  assert.equal(byId(store, "voice").new, true);

  // Heard in the inbox (its reply played to the end): the new dot goes out.
  inbox = { ...inbox, items: inbox.items.map((item) => ({ ...item, heard: true, heardAt: at(32).toISOString() })) };
  store = syncTopics(store, [], inbox, at(32));
  assert.equal(byId(store, "voice").new, false);
  assert.equal(byId(store, "voice").heardAt, at(32).toISOString());
  // Attached once only.
  assert.equal(syncTopics(store, [], inbox, at(33)), store);
});

test("a result whose brain reply carries the topic's tag attaches to it; the reply heard clears new", () => {
  let store = tags(fresh(), '[topic id="release" title="Release notes"]', 1);
  const reply = {
    id: "a2",
    type: "assistant_message",
    text: '[new topic] Lead: draft ready with three fixes. [topic id="release" state=open summary="Draft ready"]',
    updatedAt: at(40).toISOString(),
    runId: "run-2",
  };
  const trigger = row({
    id: "m1",
    type: "user_message",
    updatedAt: at(39).toISOString(),
    runId: "run-2",
    trigger: { kind: "message", threadId: "lead-thread", outcome: null, lead: "draft ready" },
  });
  const inbox = captureInbox({ items: [], digestAt: null }, [trigger, row(reply)], context);
  const replies = [{ id: reply.id, text: reply.text, at: reply.updatedAt }];
  store = syncTopics(store, replies, inbox, at(41));
  const topic = byId(store, "release");
  assert.deepEqual(topic.inbox, [inbox.items[0].id]);
  assert.equal(topic.new, true);
  assert.equal(topic.updatedAt, at(41).toISOString());
  assert.ok(topic.history.some((entry) => entry.kind === "result"));
  // The reply carrying its tag played to the end in a call (topics/store.ts sends `heard`).
  store = applyTopicChange(store, { heard: ["release"] }, at(42));
  assert.equal(byId(store, "release").new, false);
  assert.equal(byId(store, "release").heardAt, at(42).toISOString());
});

test("results from threads no topic links stay in the inbox only", () => {
  const store = tags(fresh(), '[topic id="a" title="A" thread="t-a"]', 1);
  const inbox = { items: [{ id: "zz", source: "s", at: at(5).toISOString(), kind: "message", outcome: null, from: "Other", threadId: "t-other", link: null, summary: "x", card: null, replyId: null, heard: false, heardAt: null }] };
  assert.equal(syncTopics(store, [], inbox, at(6)), store);
});

test("wire: changes and stores parse safely", () => {
  assert.deepEqual(parseTopicChange({ tags: '[topic id="a"]' }), { tags: '[topic id="a"]' });
  assert.deepEqual(parseTopicChange({ done: "a" }), { done: "a" });
  assert.deepEqual(parseTopicChange({ call: "end" }), { call: "end" });
  assert.deepEqual(parseTopicChange({ remove: ["a"] }), { remove: ["a"] });
  assert.equal(parseTopicChange({ call: "later" }), null);
  assert.equal(parseTopicChange("x"), null);
  const store = tags(fresh(), '[topic id="a" title="A"]');
  assert.deepEqual(parseTopics(JSON.parse(JSON.stringify(store))), store);
  assert.deepEqual(parseTopics({ topics: [{ id: 1 }] }, T0).topics, []);
  assert.equal(applyTopicChange(store, { remove: ["a"] }, at(2)).topics.length, 0);
});

test("topics line only when the list changed or the words name a topic", () => {
  let store = tags(fresh(), '[topic id="stt" title="Speech-to-text" state=working summary="testing"]');
  store = tags(store, '[topic id="voice" title="Pick a voice" state=waiting-you]', 2);
  // Words that name a topic or the list.
  for (const words of ["what about 3", "what about three", "3 is done", "drop 4", "number 2", "#2", "2", "what did we forget", "any topics?", "how is the speech-to-text thing", "pick a voice please", "what about stt"]) {
    assert.equal(wordsNameTopics(words, store), true, words);
  }
  // Words that don't.
  for (const words of ["ok thanks", "", "run the tests", "I have 3 apples", "what's the weather"]) {
    assert.equal(wordsNameTopics(words, store), false, words);
  }
  // Closed topics are not named by their title.
  store = applyTopicChange(store, { tags: '[topic done id="stt"]' }, at(3));
  assert.equal(wordsNameTopics("speech-to-text", store), false);
});

test("the line is sent once, again only on a change or when named, and never when there are no topics", () => {
  let store = tags(fresh(), '[topic id="stt" title="Speech-to-text" state=working summary="testing"]');
  const now = at(10);
  const first = topicsLineToSend(store, null, "hello", now);
  assert.match(first.line, /^\[topics: 1 open · 1 stt "Speech-to-text" working: testing\]\n$/);
  // Same list, unrelated words: nothing goes out.
  const second = topicsLineToSend(store, first.sent, "ok thanks", now);
  assert.equal(second.line, "");
  assert.equal(second.sent, first.sent);
  // Words naming a topic: the list again.
  assert.equal(topicsLineToSend(store, first.sent, "what about 1", now).line, first.line);
  // The list changed (new topic, new summary): the list again, once.
  store = tags(store, '[topic id="stt" summary="second model running"]', 5);
  const third = topicsLineToSend(store, first.sent, "ok thanks", now);
  assert.match(third.line, /second model running/);
  assert.equal(topicsLineToSend(store, third.sent, "and then?", now).line, "");
  // A new call forgets what was sent.
  assert.equal(topicsLineToSend(store, null, "hi", now).line, third.line);
  // No topics: nothing, and what was sent is kept.
  assert.deepEqual(topicsLineToSend(fresh(), "x", "what about 3", now), { line: "", sent: "x" });
});
