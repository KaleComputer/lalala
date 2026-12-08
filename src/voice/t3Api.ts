// v3's reads and writes to T3 Code besides the brain's own stream, the same in the app and on
// lalala.talk: through the tab's own harness, straight to the paired T3 over its socket
// (src/voice/adapters/harness/paired.ts). No server in between.
import type { HarnessAdapter, HarnessBrain, HarnessModelSelection, HarnessThread } from "./adapters";

const NOT_PAIRED = "Not paired with T3 Code yet";

function harness(): HarnessAdapter {
  const via = globalThis.__lalalaAdapters?.harness;
  if (!via) throw new Error(NOT_PAIRED);
  return via;
}

/** The brain thread's model and T3's models. */
export async function readBrain(): Promise<HarnessBrain> {
  const via = harness();
  if (!via.brain) throw new Error(NOT_PAIRED);
  return via.brain();
}

/** Sets the brain thread's model and options; answers with the brain as it is now. */
export async function configureBrain(modelSelection: HarnessModelSelection): Promise<HarnessBrain> {
  const via = harness();
  if (!via.configureBrain) throw new Error(NOT_PAIRED);
  return via.configureBrain(modelSelection);
}

/** An agent thread's latest messages, or only its title. */
export async function readAgentThread(
  id: string,
  options: { readonly titleOnly?: boolean } = {},
): Promise<HarnessThread> {
  const via = harness();
  if (!via.thread) throw new Error(NOT_PAIRED);
  return via.thread(id, { titleOnly: options.titleOnly === true });
}

/** A message into an agent thread. */
export async function sendToAgentThread(threadId: string, text: string): Promise<void> {
  const via = harness();
  if (!via.sendToThread) throw new Error(NOT_PAIRED);
  return via.sendToThread(threadId, text);
}
