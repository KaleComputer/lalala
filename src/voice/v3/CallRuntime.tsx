// The call engine + call UI wrapper for v3: mounts useVoiceEngine and CallScreen only when the
// user starts a call, presses Ctrl+Option+V, has auto-start on, or has a held recording.
import { memo, useEffect, useRef } from "react";

import { useVoiceEngine, type VoiceEngine } from "../voiceEngine";
import { CallScreen } from "./call/Call";
import { setCallRuntimeOwnsOutbox } from "./chatSend";
import { callConnected } from "./callFormat";
import { setCallView, useCallView } from "./stores";

export type CallRuntimeState = {
  readonly live: boolean;
  /** The mic is granted and the call really runs: the call's time starts here, never at the tap. */
  readonly connected: boolean;
  readonly starting: boolean;
  readonly compacting: boolean;
  readonly heldMessage: string | null;
};

export type CallActions = {
  readonly startCall: () => void;
  readonly toggleCall: () => void;
  readonly sendWords: VoiceEngine["sendWords"];
  readonly compactNow: () => Promise<boolean>;
  readonly retryHeld: () => void;
};

const CallRuntime = memo(function CallRuntime({
  startOnReady,
  onStarted,
  actionsRef,
  onState,
}: {
  readonly startOnReady: boolean;
  readonly onStarted: () => void;
  readonly actionsRef: { current: CallActions | null };
  readonly onState: (state: CallRuntimeState) => void;
}) {
  // Load user rules before voiceEngine sends any turn.
  useEffect(() => {
    void globalThis.__lalalaLoadUserRules?.();
    setCallRuntimeOwnsOutbox(true);
    return () => {
      setCallRuntimeOwnsOutbox(false);
      actionsRef.current = null;
    };
  }, [actionsRef]);

  const engine = useVoiceEngine({ prewarmOnShow: false });
  const view = useCallView();
  const startedRef = useRef(false);
  const lastStateRef = useRef<CallRuntimeState | null>(null);

  useEffect(() => {
    if (engine === null) {
      actionsRef.current = null;
      return;
    }
    actionsRef.current = {
      startCall: engine.startCall,
      toggleCall: engine.toggleCall,
      sendWords: engine.sendWords,
      compactNow: engine.compactNow,
      retryHeld: engine.retryHeld,
    };
    const live = engine.phase !== "off" || engine.starting;
    const connected = callConnected(engine);
    const heldMessage = engine.bar.held !== null ? engine.bar.message : null;
    const prev = lastStateRef.current;
    if (
      prev === null ||
      prev.live !== live ||
      prev.connected !== connected ||
      prev.starting !== engine.starting ||
      prev.compacting !== engine.compacting ||
      prev.heldMessage !== heldMessage
    ) {
      const next: CallRuntimeState = {
        live,
        connected,
        starting: engine.starting,
        compacting: engine.compacting,
        heldMessage,
      };
      lastStateRef.current = next;
      onState(next);
    }
    if (startOnReady && !startedRef.current) {
      startedRef.current = true;
      onStarted();
      setCallView("full");
      if (!live) engine.startCall();
    }
  }, [engine, startOnReady, onStarted, actionsRef, onState]);

  const live = engine !== null && (engine.phase !== "off" || engine.starting);
  if (!live || engine === null || view !== "full") return null;
  return <CallScreen engine={engine} />;
});

export default CallRuntime;
