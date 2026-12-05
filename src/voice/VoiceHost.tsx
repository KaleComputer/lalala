import type { ComponentProps } from "react";

import { VoiceBar } from "./VoiceBar";
import { useVoiceEngine } from "./voiceEngine";

/**
 * lalala: a hands-free conversation with the brain thread (LALALA_THREAD_ID). The user's
 * words go to that thread as turns, its finished replies are spoken back, and the thread (a normal
 * agent with T3's tools) acts on the instance or edits this UI. Ctrl+Option+V toggles the mic.
 * The engine is useVoiceEngine (voiceEngine.ts); this draws it as the voice bar.
 */
export function VoiceHost({
  bar,
  autoStart = false,
}: {
  readonly bar?: Partial<ComponentProps<typeof VoiceBar>>;
  /** Starts the call as soon as the voice is set up (lalala.talk, right after pairing). */
  readonly autoStart?: boolean;
} = {}) {
  const engine = useVoiceEngine({ autoStart });
  if (engine === null) return null;
  return <VoiceBar {...bar} {...engine.bar} />;
}
