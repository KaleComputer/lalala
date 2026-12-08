// A card's typed send: by default out of a call it starts one; `{ call: false }` never does.
// Run: node --experimental-strip-types --test scripts/send-typed/check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import { typedSend } from "../../src/voice/sendTyped.ts";

const fake = (inCall) => {
  const seen = [];
  return {
    seen,
    deps: {
      inCall: () => inCall,
      startCall: async () => void seen.push("call"),
      send: () => (seen.push("send"), true),
    },
  };
};

test("call: false never starts a call, in or out of one, and still sends", async () => {
  for (const inCall of [false, true]) {
    const { seen, deps } = fake(inCall);
    assert.equal(await typedSend({ call: false }, deps), true);
    assert.deepEqual(seen, ["send"]);
  }
});

test("by default, out of a call the call starts before the words go", async () => {
  for (const options of [undefined, {}, { call: true }]) {
    const { seen, deps } = fake(false);
    assert.equal(await typedSend(options, deps), true);
    assert.deepEqual(seen, ["call", "send"]);
  }
});

test("in a call, a default send just sends", async () => {
  const { seen, deps } = fake(true);
  await typedSend(undefined, deps);
  assert.deepEqual(seen, ["send"]);
});
