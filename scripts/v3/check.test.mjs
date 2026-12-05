// lalala v3's chat text: the user's own words without what the page adds for the brain, and the
// brain's replies without their tags (a half tag still streaming never shows).
import assert from "node:assert/strict";
import { test } from "node:test";

import { chatReplyText, chatUserText } from "../../src/voice/chatText.ts";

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
