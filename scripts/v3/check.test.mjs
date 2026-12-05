// lalala v3's chat text: the user's own words without what the page adds for the brain, and the
// brain's replies without their tags (a half tag still streaming never shows).
import assert from "node:assert/strict";
import { test } from "node:test";

import { chatReplyText, chatUserText } from "../../src/voice/chatText.ts";
import {
  buildOffsets,
  computeRange,
  patchOffsetsFrom,
  rangeCoversViewport,
} from "../../src/voice/v3/virtualList.ts";

test("the user's words lose the rules link and the page's tags", () => {
  assert.equal(
    chatUserText(
      '[lalala voice rules](t3-context://v1/terminal/lalala-brief-abc)\n\nhello there\n\n[unheard: "x"]\n[unanswered: "y"]\n[held: 2]\n[inbox: 1 unread · k3 Agent: done]\n[every turn: be short]\n[canvas: Ideas (id c1) · follow on · delegates: default effort=high]',
    ),
    "hello there",
  );
  assert.equal(chatUserText("what's up\n\n[canvas: none · follow off · delegates: default]"), "what's up");
  assert.equal(chatUserText("rules\n---\n\nThe user says: inline brief\n\n[canvas: none]"), "inline brief");
  assert.equal(chatUserText("keep [brackets] the user typed"), "keep [brackets] the user typed");
});

test("the brain's replies lose their tags; a tag still coming in is held back", () => {
  assert.equal(chatReplyText("[new topic] [about: speech-bench] Beta lead: done. [focus: x]"), "Beta lead: done.");
  assert.equal(chatReplyText('Made it. [card id="bench" title="Bench"]'), "Made it.");
  assert.equal(chatReplyText("Yes it is [new to", true), "Yes it is");
  assert.equal(chatReplyText("A list [1] stays"), "A list [1] stays");
});

test("virtualList keeps rendered slice bounded across 1,000 entries and updates offsets incrementally", () => {
  const entries = Array.from({ length: 1000 }, (_, i) => ({
    kind: i % 2 === 0 ? "user" : "assistant",
    id: `m${i}`,
    at: 1_700_000_000_000 + i * 60_000,
    text: `Message number ${i} with enough words to wrap cleanly on mobile screens.`,
    attachments: [],
    pending: null,
    streaming: false,
    cards: [],
  }));
  const measured = new Map();
  const offsets = buildOffsets(entries, measured, 393, 18);
  assert.equal(offsets.length, 1001);
  assert.ok(offsets[1000] > 50_000);

  const bottom = computeRange(offsets, offsets[1000] - 650, 650);
  assert.equal(bottom.end, 1000);
  assert.equal(bottom.bottomPad, 0);
  assert.ok(bottom.end - bottom.start >= 18 && bottom.end - bottom.start <= 45);
  assert.ok(rangeCoversViewport(offsets, bottom, offsets[1000] - 650, 650));

  const top = computeRange(offsets, 0, 650);
  assert.equal(top.start, 0);
  assert.equal(top.topPad, 0);
  assert.ok(top.end - top.start >= 18 && top.end - top.start <= 45);
  assert.equal(rangeCoversViewport(offsets, bottom, 0, 650), false);

  // Patching a measured height propagates cleanly to all following offsets.
  const prevTotal = offsets[1000];
  const prevRow0 = offsets[1] - offsets[0];
  measured.set("m0", prevRow0 + 40);
  patchOffsetsFrom(offsets, entries, measured, 393, 18, 0);
  assert.equal(offsets[1], prevRow0 + 40);
  assert.equal(offsets[1000], prevTotal + 40);
});
