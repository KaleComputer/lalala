// Live compaction turn items and `/compact` run context derivation (shared by vite/t3bridge.mjs
// and src/voice/adapters/harness/browser.ts).
// Run: node --experimental-strip-types --test scripts/compaction/check.test.mjs
import assert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { test } from "node:test";

import {
  collectCompactionItems,
  deriveBrainContext,
  isCompactionMessage,
  slimCompactionItem,
  slimRun,
} from "../../src/voice/adapters/harness/compaction.ts";
import {
  COMPACTION_LINES,
  NO_COMPACTION_NOTICE,
  stepCompactionNotice,
  timVoiceHoldsFloor,
} from "../../src/voice/compactionNotice.ts";

const usage = {
  usedTokens: 240_000,
  maxTokens: 1_000_000,
  promptCacheTtlMs: 300_000,
  updatedAt: "2026-11-22T20:00:00.000Z",
};

test("live running compaction turn item sets compacting and compactStartedAt for any provider", () => {
  const runs = new Map([
    [
      "r1",
      slimRun({
        id: "r1",
        status: "running",
        userMessageId: "m-normal",
        workStartedAt: "2026-11-22T20:01:00.000Z",
      }),
    ],
  ]);
  const compactionItems = new Map([
    [
      "c1",
      slimCompactionItem({
        id: "c1",
        type: "compaction",
        runId: "r1",
        status: "running",
        startedAt: "2026-11-22T20:01:05.000Z",
        completedAt: null,
        updatedAt: "2026-11-22T20:01:05.000Z",
      }),
    ],
  ]);

  const during = deriveBrainContext({
    usage,
    claude: false,
    runs,
    compactions: new Set(),
    compactionItems,
  });
  assert.deepEqual(during, {
    usedTokens: 240_000,
    maxTokens: 1_000_000,
    reportedAt: Date.parse("2026-11-22T20:00:00.000Z"),
    cacheTtlMs: 300_000,
    claude: false,
    compacting: true,
    compactedAt: null,
    compactStartedAt: Date.parse("2026-11-22T20:01:05.000Z"),
    compactTookMs: [],
  });

  // Once the compaction item finishes mid-turn, compacting clears immediately even while r1 still replies.
  compactionItems.set(
    "c1",
    slimCompactionItem({
      id: "c1",
      type: "compaction",
      runId: "r1",
      status: "completed",
      startedAt: "2026-11-22T20:01:05.000Z",
      completedAt: "2026-11-22T20:01:23.000Z",
      updatedAt: "2026-11-22T20:01:23.000Z",
    }),
  );

  const after = deriveBrainContext({
    usage,
    claude: false,
    runs,
    compactions: new Set(),
    compactionItems,
  });
  assert.equal(after?.compacting, false);
  assert.equal(after?.compactStartedAt, null);
  assert.equal(after?.compactedAt, Date.parse("2026-11-22T20:01:23.000Z"));
  assert.deepEqual(after?.compactTookMs, [18_000]);
});

test("live compaction turn item works even before tokenUsage is reported", () => {
  const runs = new Map([
    [
      "r1",
      slimRun({
        id: "r1",
        status: "running",
        userMessageId: "m1",
        startedAt: "2026-11-22T20:02:00.000Z",
      }),
    ],
  ]);
  const compactionItems = new Map([
    [
      "c1",
      slimCompactionItem({
        id: "c1",
        type: "compaction",
        runId: "r1",
        status: "running",
        startedAt: "2026-11-22T20:02:02.000Z",
        updatedAt: "2026-11-22T20:02:02.000Z",
      }),
    ],
  ]);

  const running = deriveBrainContext({
    usage: null,
    claude: false,
    runs,
    compactions: new Set(),
    compactionItems,
  });
  assert.equal(running?.compacting, true);
  assert.equal(running?.compactStartedAt, Date.parse("2026-11-22T20:02:02.000Z"));
  assert.equal(running?.reportedAt, 0);

  // Failed/cancelled compaction clears compacting without recording a completed compaction.
  compactionItems.set(
    "c1",
    slimCompactionItem({
      id: "c1",
      type: "compaction",
      runId: "r1",
      status: "failed",
      startedAt: "2026-11-22T20:02:02.000Z",
      updatedAt: "2026-11-22T20:02:09.000Z",
    }),
  );
  const failed = deriveBrainContext({
    usage: null,
    claude: false,
    runs,
    compactions: new Set(),
    compactionItems,
  });
  assert.equal(failed, null);
});

test("running compaction item does not stay stuck once its run has ended", () => {
  const runs = new Map([
    [
      "r1",
      slimRun({
        id: "r1",
        status: "interrupted",
        userMessageId: "m1",
        startedAt: "2026-11-22T20:03:00.000Z",
        completedAt: "2026-11-22T20:03:10.000Z",
      }),
    ],
  ]);
  const compactionItems = new Map([
    [
      "c1",
      slimCompactionItem({
        id: "c1",
        type: "compaction",
        runId: "r1",
        status: "running",
        startedAt: "2026-11-22T20:03:01.000Z",
        updatedAt: "2026-11-22T20:03:01.000Z",
      }),
    ],
  ]);

  const ctx = deriveBrainContext({
    usage,
    claude: false,
    runs,
    compactions: new Set(),
    compactionItems,
  });
  assert.equal(ctx?.compacting, false);
  assert.equal(ctx?.compactStartedAt, null);
});

test("explicit /compact run and compaction item stay aligned without double-counting compactTookMs", () => {
  const msg = { id: "m-compact", role: "user", text: " /compact ", attachments: [] };
  assert.equal(isCompactionMessage(msg), true);
  assert.equal(
    isCompactionMessage({ id: "m-attach", role: "user", text: "/compact", attachments: [{}] }),
    false,
  );

  const compactions = new Set([msg.id]);
  const runs = new Map([
    [
      "r-compact",
      slimRun({
        id: "r-compact",
        status: "running",
        userMessageId: msg.id,
        workStartedAt: "2026-11-22T20:05:00.000Z",
      }),
    ],
  ]);
  const compactionItems = new Map([
    [
      "c-compact",
      slimCompactionItem({
        id: "c-compact",
        type: "compaction",
        runId: "r-compact",
        status: "running",
        startedAt: "2026-11-22T20:05:01.000Z",
        updatedAt: "2026-11-22T20:05:01.000Z",
      }),
    ],
  ]);

  const active = deriveBrainContext({ usage, claude: true, runs, compactions, compactionItems });
  assert.equal(active?.compacting, true);
  // Keeps the earliest active start so the defrag clock never jumps forward mid-run.
  assert.equal(active?.compactStartedAt, Date.parse("2026-11-22T20:05:00.000Z"));

  compactionItems.set(
    "c-compact",
    slimCompactionItem({
      id: "c-compact",
      type: "compaction",
      runId: "r-compact",
      status: "completed",
      startedAt: "2026-11-22T20:05:01.000Z",
      completedAt: "2026-11-22T20:05:26.000Z",
      updatedAt: "2026-11-22T20:05:26.000Z",
    }),
  );
  runs.set(
    "r-compact",
    slimRun({
      id: "r-compact",
      status: "completed",
      userMessageId: msg.id,
      workStartedAt: "2026-11-22T20:05:00.000Z",
      completedAt: "2026-11-22T20:05:27.000Z",
    }),
  );

  // Add an older /compact run without a compaction item to verify oldest-first ordering.
  compactions.add("m-older");
  runs.set(
    "r-older",
    slimRun({
      id: "r-older",
      status: "completed",
      userMessageId: "m-older",
      requestedAt: "2026-11-22T19:00:00.000Z",
      completedAt: "2026-11-22T19:00:12.000Z",
    }),
  );

  const done = deriveBrainContext({ usage, claude: true, runs, compactions, compactionItems });
  assert.equal(done?.compacting, false);
  assert.equal(done?.compactStartedAt, null);
  assert.equal(done?.compactedAt, Date.parse("2026-11-22T20:05:27.000Z"));
  assert.deepEqual(done?.compactTookMs, [12_000, 25_000]);
});

test("collectCompactionItems keeps local compaction items and ignores inherited/non-compaction rows", () => {
  const items = collectCompactionItems([
    {
      visibility: "inherited",
      item: { id: "c-parent", type: "compaction", runId: "r0", status: "running" },
    },
    {
      visibility: "local",
      item: { id: "a1", type: "assistant_message", runId: "r1", status: "completed" },
    },
    {
      visibility: "local",
      item: {
        id: "c-local",
        type: "compaction",
        runId: "r1",
        status: "running",
        startedAt: "2026-11-22T20:10:00.000Z",
      },
    },
  ]);

  assert.deepEqual([...items.keys()], ["c-local"]);
  assert.equal(items.get("c-local")?.status, "running");
});

test("both vite/t3bridge.mjs and browser harness wire live compaction turn items through deriveBrainContext", () => {
  const root = NodePath.resolve(import.meta.dirname, "../..");
  for (const rel of ["vite/t3bridge.mjs", "src/voice/adapters/harness/browser.ts"]) {
    const source = NodeFS.readFileSync(NodePath.join(root, rel), "utf8");
    assert.match(source, /deriveBrainContext/, `${rel} should derive context via deriveBrainContext`);
    assert.match(
      source,
      /collectCompactionItems\(projection\.visibleTurnItems\)/,
      `${rel} should hydrate compactionItems from snapshot visibleTurnItems`,
    );
    assert.match(
      source,
      /payload\.type === "compaction"/,
      `${rel} should react to live turn-item.updated compaction items`,
    );
  }
});

// Tim, 18 Dec: with the screen off a call says when the brain compacts, and when it is done.

test("a compaction is said once at its start and 'done' only once a newer one finished", () => {
  let step = stepCompactionNotice(NO_COMPACTION_NOTICE, true, 1_000);
  assert.equal(step.say, "start");
  step = stepCompactionNotice(step.state, true, 1_000);
  assert.equal(step.say, null, "the start is said once");
  step = stepCompactionNotice(step.state, false, 2_000);
  assert.equal(step.say, "done");
  assert.deepEqual(step.state, NO_COMPACTION_NOTICE);
  assert.equal(stepCompactionNotice(step.state, false, 2_000).say, null, "nothing more after done");
});

test("a compaction that ends with no newer finished one says it stopped, never done", () => {
  const started = stepCompactionNotice(NO_COMPACTION_NOTICE, true, 1_000);
  assert.equal(stepCompactionNotice(started.state, false, 1_000).say, "stopped");
  const first = stepCompactionNotice(NO_COMPACTION_NOTICE, true, null);
  assert.equal(stepCompactionNotice(first.state, false, null).say, "stopped");
  assert.equal(stepCompactionNotice(first.state, false, 5).say, "done", "a thread's first compaction");
});

test("no end is said for a start that was never said", () => {
  assert.equal(stepCompactionNotice(NO_COMPACTION_NOTICE, false, 9_000).say, null);
});

test("the lines are short and say wait, then done", () => {
  assert.match(COMPACTION_LINES.start, /compacting/i);
  assert.match(COMPACTION_LINES.start, /wait/i);
  assert.match(COMPACTION_LINES.done, /compacting is done/i);
  for (const line of Object.values(COMPACTION_LINES)) assert.ok(line.split(/\s+/).length <= 8, line);
});

// Tim, 19 Dec: "when compacting was done, I didn't get a message, I just heard the microphone click."

test("the call's own line never waits behind a noise turn, only behind Tim's voice", () => {
  const quiet = { muted: false, inSpeech: false, turnVoiced: false, turnVoiceMs: 0, pendingTranscriptions: 0 };
  assert.equal(timVoiceHoldsFloor(quiet), false);
  // 19 Dec's room: a turn every 2.6 s, marked voiced before the comb was proven, with no voice in it.
  assert.equal(timVoiceHoldsFloor({ ...quiet, inSpeech: true, turnVoiced: true }), false, "noise turn");
  assert.equal(timVoiceHoldsFloor({ ...quiet, inSpeech: true, turnVoiced: true, turnVoiceMs: 540 }), true, "Tim talks");
  assert.equal(timVoiceHoldsFloor({ ...quiet, pendingTranscriptions: 1 }), true, "his words are being written");
  assert.equal(timVoiceHoldsFloor({ ...quiet, muted: true, inSpeech: true, turnVoiced: true, turnVoiceMs: 900 }), false);
});

test("the call's own lines wait apart: Tim's words never drop them unheard, a barge-in says them again", () => {
  const source = NodeFS.readFileSync(new URL("../../src/voice/speech.ts", import.meta.url), "utf8");
  const body = (name) => {
    const start = source.indexOf(`\n  ${name}(`);
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf("\n  }\n", start));
  };
  const notice = body("compactionNotice");
  assert.match(notice, /ownWaiting/, "the notice queues as the call's own line");
  assert.doesNotMatch(notice, /this\.speak\(/, "never through the reply queue that noise holds and Tim drops");
  assert.doesNotMatch(body("timSpoke"), /ownWaiting/, "his words never take the own line away");
  assert.match(body("private stopForTim"), /ownWaiting\.push/, "a cut own line plays again after him");
  assert.match(body("private onFrame"), /releaseOwn\(player\)/);
});
