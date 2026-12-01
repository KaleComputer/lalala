// The transcript journal (vite/transcripts.mjs): every word a page holds is on the computer's disk, and the words a
// thread never took are listed for recovery (1 Dec: an answer was lost with the phone link signed out).
import assert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { test } from "node:test";

const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lalala-transcripts-"));
process.env.LALALA_LOG_DIR = dir;
const { journalPage, journalStt, readTranscripts, transcriptsFile } = await import("../../vite/transcripts.mjs");

test("held words stay open until delivered, a recording's words replace its partial", () => {
  const said = Date.now();
  journalPage({ heard: [{ id: "a", text: "first words", said, messageId: "m1", device: "phone" }] }, 5780);
  journalPage(
    { heard: [{ id: "b", text: "the start of a long", said, messageId: "m2", device: "phone", pending: true }] },
    5780,
  );
  let { open } = readTranscripts(0);
  assert.deepEqual(open.map((entry) => [entry.id, entry.text, entry.pending ?? false]), [
    ["a", "first words", false],
    ["b", "the start of a long", true],
  ]);

  journalPage({ heard: [{ id: "b", text: "the start of a long answer, whole", said, messageId: "m2" }], delivered: ["a"] }, 5780);
  ({ open } = readTranscripts(0));
  assert.deepEqual(open.map((entry) => [entry.id, entry.text, entry.pending ?? false]), [
    ["b", "the start of a long answer, whole", false],
  ]);

  journalPage({ delivered: ["b"] }, 5780);
  assert.deepEqual(readTranscripts(0).open, []);
});

test("the computer's transcripts are journaled, empty ones and bad batches are not", () => {
  journalStt("  hello there  ", 5780);
  journalStt("", 5780);
  assert.equal(journalPage({ heard: [{ text: "no id" }, { id: 5, text: "bad id" }], delivered: [null] }, 5780), 0);
  assert.equal(journalPage(null, 5780), 0);
  assert.deepEqual(readTranscripts(0).stt.map((entry) => entry.text), ["hello there"]);
});

test("a torn line never hides the rest", () => {
  NodeFS.appendFileSync(transcriptsFile(), '{"at":"broken\n');
  journalPage({ heard: [{ id: "c", text: "after the tear", said: Date.now() }] }, 5780);
  assert.deepEqual(readTranscripts(0).open.map((entry) => entry.id), ["c"]);
});
