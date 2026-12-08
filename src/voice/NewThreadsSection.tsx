import { useEffect, useState } from "react";

import { readSession } from "./adapters/harness/t3";
import { readBrain } from "./t3Api";
import { type Brain, Section, ThreadsSection } from "./VoiceSettings";

/** The models the paired T3 offers, read once per open page, for the new threads' picker. */
function useBrain(): { readonly brain: Brain | null; readonly loading: boolean } {
  const [state, setState] = useState<{ brain: Brain | null; loading: boolean }>(() => ({
    brain: null,
    loading: readSession() !== null,
  }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the paired T3's models through the tab's harness (outside React) while this page is open
  useEffect(() => {
    if (readSession() === null) return;
    let cancelled = false;
    readBrain()
      .then((brain) => {
        if (!cancelled) setState({ brain: brain as Brain, loading: false });
      })
      .catch(() => {
        if (!cancelled) setState({ brain: null, loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}

/** New threads: the model and options the brain hands to `delegate_task`. */
export function NewThreadsSection() {
  const { brain, loading } = useBrain();
  if (!loading && brain === null && readSession() === null)
    return <Section title="New threads" note="Pair with your T3 Code first, under Connection." />;
  return <ThreadsSection brain={brain} loading={loading} />;
}
