// The voice models fit into an iPhone page (31 Dec: "Out of memory" with hardly anything in use, two calls
// without a voice). onnxruntime asks for 4 GB of shared memory per model, and WebKit on a phone sets the
// maximum aside at once. Measured in the iPhone simulator (iOS 27): three of those fit, the fourth gets
// "RangeError: Out of memory"; with the caps here three whole sets of a call's models do.
// Run: node --experimental-strip-types --no-warnings --test scripts/phone-memory/check.test.mjs
import "../v3/resolve.mjs";

import assert from "node:assert/strict";
import * as NodeFS from "node:fs";
import { test } from "node:test";

globalThis.self ??= globalThis;
self.postMessage ??= () => {};
const { cappedMemory } = await import("../../src/voice/browserSpeech/wasmMeter.ts");
const { errorTag, HEARING_MEMORY_TEXT, VOICE_MEMORY_TEXT, VOICE_SLOW_TEXT } = await import("../../src/voice/voiceErrors.ts");
const source = (name) => NodeFS.readFileSync(new URL(`../../src/voice/browserSpeech/${name}`, import.meta.url), "utf8");

test("a runtime's 4 GB maximum becomes the model's own; what asks for less, or no maximum, stays", () => {
  const asked = { initial: 256, maximum: 65_536, shared: true };
  assert.deepEqual(cappedMemory(asked, 2_048), { initial: 256, maximum: 2_048, shared: true });
  assert.equal(cappedMemory(asked, null), asked);
  assert.deepEqual(cappedMemory({ initial: 256, maximum: 512 }, 2_048), { initial: 256, maximum: 512 });
  assert.deepEqual(cappedMemory({ initial: 256 }, 2_048), { initial: 256 });
  assert.equal(cappedMemory({ initial: 4_096, maximum: 65_536 }, 2_048).maximum, 4_096, "never under what it starts with");
});

test("a memory made with the cap still takes a module that declares 4 GB, and grows up to the cap", async () => {
  const memory = new WebAssembly.Memory(cappedMemory({ initial: 1, maximum: 65_536, shared: true }, 4));
  // (module (import "a" "m" (memory 1 65536 shared)))
  const bytes = Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 2, 11, 1, 1, 97, 1, 109, 2, 3, 1, 128, 128, 4]);
  await WebAssembly.instantiate(bytes, { a: { m: memory } });
  memory.grow(3);
  assert.throws(() => memory.grow(1), RangeError);
});

test("every speech worker caps its memory, with room over the most it was ever seen to use", () => {
  const most = { "vad.worker.ts": 29, "duplexTurn.worker.ts": 17, "smartTurn.worker.ts": 89, "kaleVoice.worker.ts": 429, "parakeet.worker.ts": 333 };
  for (const [name, MB] of Object.entries(most)) {
    const cap = Number(/capWasmMemory\((\d+)\)/.exec(source(name))?.[1]);
    assert.ok(cap >= MB * 1.5, `${name}: ${cap} MB for ${MB} MB`);
  }
});

test("the screen says it in a few plain words: no voice, can't hear you, or still loading", () => {
  assert.deepEqual([errorTag(VOICE_MEMORY_TEXT, true).tag, errorTag(VOICE_MEMORY_TEXT, true).hint], ["No voice", "Close lalala fully and reopen it"]);
  assert.equal(errorTag(HEARING_MEMORY_TEXT, true).tag, "Can't hear you");
  assert.equal(errorTag(VOICE_SLOW_TEXT, true).tag, "No voice yet");
});
