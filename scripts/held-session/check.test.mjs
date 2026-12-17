// Held words never go on their own after a reload or a restored tab, whatever their age; only this page's
// own sends retry by themselves. Restored words show in the chat with when they were said, plus Send and
// Drop (17 Dec: a background-restored iPhone Chrome tab sent three messages from 16 Dec into the brain).
// Run: node --experimental-strip-types --no-warnings --test scripts/held-session/check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

// The page the outbox runs in: localStorage, a quiet window, and no journal or log server (shared: false).
const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => void store.set(key, String(value)),
  removeItem: (key) => void store.delete(key),
};
globalThis.sessionStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
globalThis.window = Object.assign(new EventTarget(), {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  matchMedia: () => ({ matches: true }),
  location: { origin: "http://127.0.0.1" },
});
globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible", readyState: "complete" });
globalThis.__lalalaAdapters = { storage: { shared: false } };

await import("../v3/resolve.mjs");
const session = await import("../../src/voice/heldSession.ts");
const outbox = await import("../../src/voice/voiceOutbox.ts");
const chatOutbox = await import("../../src/voice/v3/chatOutbox.ts");
const { chatEntries } = await import("../../src/voice/v3/chatModel.ts");

const { nextTypedToSend, ownHeld, ownHeldWords, restoredHeld, heldSince, restoredText, saidWhen } = session;
const newPage = (id) => {
  globalThis.__lalalaHeldSession = id;
  outbox.syncOutboxFromStorage();
};
const stored = () => JSON.parse(store.get("lalala:outbox") ?? "[]");

test("words held by this page are its own; words without a session or from another page are restored", () => {
  newPage("page-a");
  assert.equal(session.pageSession(), "page-a");
  assert.equal(ownHeld({ session: "page-a" }), true);
  assert.equal(restoredHeld({ session: "page-b" }), true);
  assert.equal(restoredHeld({}), true, "words stored before sessions existed never go on their own");
  assert.equal(heldSince({ at: 1_000 }), 1_000);
  assert.equal(heldSince({ at: 1_000, adoptedAt: 5_000 }), 5_000, "a tap on Send times the held notice from the tap");
});

test("17 Dec: three words held on 16 Dec never send after the tab comes back, however old or new", () => {
  store.clear();
  newPage("page-16-dec");
  const a = outbox.holdWords("first thing", [], [], []);
  outbox.holdWords("second thing", [], [], []);
  outbox.holdWords("third thing", [], [], []);
  assert.equal(nextTypedToSend(outbox.heldWords())?.id, a.id, "the page that held them sends them while it lives");
  assert.ok(stored().every((words) => words.session === "page-16-dec"));

  // iOS killed the tab; it loads again (a new page) the next morning, or ten seconds later: same rule.
  newPage("page-17-dec");
  assert.equal(outbox.heldWords().length, 3, "nothing is lost");
  assert.equal(nextTypedToSend(outbox.heldWords()), undefined, "nothing goes on its own");
  assert.equal(ownHeldWords(outbox.heldWords()).length, 0, "no held notice, no retry loop, no transcribing");
});

test("Send makes restored words this page's own (they keep when they were said); Drop lets them go unsent", () => {
  const [first, second, third] = outbox.heldWords();
  const sent = outbox.adoptWords(second.id);
  assert.equal(sent?.session, "page-17-dec");
  assert.equal(sent?.at, second.at, "still shows when it was said");
  assert.ok(typeof sent?.adoptedAt === "number");
  assert.equal(nextTypedToSend(outbox.heldWords())?.id, second.id, "only the tapped words go");

  outbox.dropWords(first.id);
  assert.deepEqual(
    outbox.heldWords().map((words) => words.id),
    [second.id, third.id],
  );
  assert.equal(nextTypedToSend(outbox.heldWords())?.id, second.id, "the untouched one still waits");
  outbox.releaseWords(second.id);
  assert.equal(nextTypedToSend(outbox.heldWords()), undefined);
});

test("a restored recording waits too: not sent, no call loaded, and it no longer holds the line", () => {
  store.clear();
  newPage("page-1");
  const recording = outbox.holdRecording(new Int16Array(16_000), { partial: "can you check the", speechMs: 900, duringReply: false, spoken: [] }, 16_000);
  assert.equal(recording.session, "page-1");
  newPage("page-2");
  assert.equal(chatOutbox.hasStoredRecordings(), false, "a restored recording loads no call");
  assert.equal(chatOutbox.hasRestoredRecordings(), true, "it is transcribed to show its words");
  const typed = outbox.holdWords("new words", [], [], []);
  assert.equal(nextTypedToSend(outbox.heldWords())?.id, typed.id, "words said now go past the restored recording");
  assert.equal(ownHeldWords(outbox.heldWords()).length, 1);
  outbox.adoptWords(recording.id);
  assert.equal(chatOutbox.hasStoredRecordings(), true, "after Send it is this page's to transcribe");
});

test("17 Dec NetBird outage: restored recordings show their words, transcribed here, and still wait for Send or Drop", async () => {
  store.clear();
  newPage("page-outage");
  const info = { partial: "", speechMs: 9_000, duringReply: false, spoken: [] };
  const first = outbox.holdRecording(new Int16Array(16_000), info, 16_000);
  const second = outbox.holdRecording(new Int16Array(8_000), info, 16_000);
  newPage("page-after-reload");
  assert.equal(restoredText(outbox.heldWords()[0]), "A recording", "before: only the label");

  // Speech still out of reach: nothing changes, and the next try starts over.
  await outbox.transcribeRestored(async () => {
    throw new Error("speech down");
  });
  assert.equal(outbox.restoredRecordingsToShow().length, 2);

  const heard = [];
  await outbox.transcribeRestored(async (audio) => {
    heard.push(audio.length);
    return audio.length === 16_000 ? "No, this is budget. Why are we talking about this now?" : null;
  });
  assert.deepEqual(heard, [16_000, 8_000], "oldest first");
  const [one, two] = outbox.heldWords();
  assert.equal(one.id, first.id);
  assert.equal(one.text, "No, this is budget. Why are we talking about this now?");
  assert.equal(one.recording, null);
  assert.equal(restoredText(one), one.text, "the chat shows the words");
  assert.equal(restoredHeld(one), true, "still restored: only Send or Drop decides");
  assert.equal(nextTypedToSend(outbox.heldWords()), undefined, "nothing goes on its own");
  assert.equal(two.id, second.id);
  assert.notEqual(two.recording, null, "no words heard: it stays a recording, never dropped unseen");
  assert.equal(outbox.restoredRecordingsToShow().length, 0, "a wordless one isn't tried again on this page");
  assert.equal(chatOutbox.hasRestoredRecordings(), true);

  // Send on the shown words sends them as typed words; filling twice changes nothing.
  outbox.adoptWords(one.id);
  outbox.fillRecording(one.id, "other words");
  assert.equal(outbox.heldWords()[0].text, one.text);
  assert.equal(nextTypedToSend(outbox.heldWords())?.id, one.id);
});

test("rewriting the outbox never loses whose words they are", () => {
  store.clear();
  newPage("page-x");
  outbox.holdWords("spoken one", [], [], []);
  // The chat's own writer (first load) rewrites the whole outbox: voiceOutbox's fields ride along.
  chatOutbox.holdTypedWords("typed two", [], []);
  outbox.syncOutboxFromStorage();
  assert.deepEqual(
    stored().map((words) => words.session),
    ["page-x", "page-x"],
  );
  const [one, two] = outbox.heldWords();
  const joined = outbox.mergeWords([one.id, two.id]);
  assert.equal(joined?.session, "page-x", "joined words stay this page's own");
  outbox.recordingFailed(joined.id);
  assert.equal(outbox.heldWords()[0].session, "page-x");
});

const NOW = Date.parse("2026-12-17T07:34:00");
const input = (held) => ({ rows: [], held, heldLong: false, calls: [], compacting: false, lastSeenAt: null, now: NOW });

test("the chat shows restored words with Send and Drop and when they were said; own words as before", () => {
  const held = [
    { id: "r1", messageId: "m1", text: "move the card", at: NOW - 17 * 3_600_000, images: [], recording: null, restored: true },
    {
      id: "r2",
      messageId: "m2",
      text: "",
      at: NOW - 17 * 3_600_000,
      images: [],
      recording: { ms: 2_000, info: { partial: "and check the", speechMs: 900, duringReply: false, spoken: [] }, tries: 0 },
      restored: true,
    },
    { id: "o1", messageId: "m3", text: "fresh words", at: NOW - 1_000, images: [], recording: null },
  ];
  const users = chatEntries(input(held)).filter((entry) => entry.kind === "user");
  assert.deepEqual(
    users.map((entry) => [entry.id, entry.text, entry.pending]),
    [
      ["held:r1", "move the card", "restored"],
      ["held:r2", "and check the", "restored"],
      ["held:o1", "fresh words", "sending"],
    ],
  );
  assert.equal(restoredText({ text: "", recording: { info: { partial: "" } } }), "A recording");
  assert.equal(restoredText({ text: "", recording: null }), "");
  assert.equal(saidWhen(NOW - 60_000, NOW), "Said 07:33");
  assert.match(saidWhen(NOW - 17 * 3_600_000, NOW), /^Said 16 Dec, 14:34$/);
});
