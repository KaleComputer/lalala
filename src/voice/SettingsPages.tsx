// The settings' pages, the same in the app and on lalala.talk: Connection pairs this browser with
// T3 Code itself, Voice brain picks the thread and its model there; the rest is this device's.
import type { ReactNode } from "react";

import { useBrainVersion } from "./adapters/harness/paired";
import { ConnectSection } from "./ConnectSection";
import { useLook } from "./extras/look";
import { NewThreadsSection } from "./NewThreadsSection";
import { useAutoStartCall, useSyncedSettings } from "./settingsStore";
import {
  BrainModelSection,
  CanvasRows,
  CreditsSection,
  LOOK_NAMES,
  OpeningSection,
  PAGE_ICONS,
  type SettingsPage,
  SoundSection,
  SpeechSection,
  ThemeSection,
  VoiceSettings,
  labsPage,
  useCanvasValue,
  useSpeechSummary,
} from "./VoiceSettings";

export function useSettingsPages(): SettingsPage[] {
  const linked = useBrainVersion() !== 0;
  const speechLine = useSpeechSummary().line;
  const canvas = useCanvasValue();
  const look = useLook();
  const { delegates, labs } = useSyncedSettings();
  const autoStart = useAutoStartCall();
  const brain: ReactNode = (
    <>
      <ConnectSection part="brain" />
      <BrainModelSection />
    </>
  );
  return [
    {
      id: "connection",
      title: "Connection",
      icon: PAGE_ICONS.connection,
      value: linked ? "Connected" : "Not connected",
      content: <ConnectSection part="connection" />,
    },
    {
      id: "startup",
      title: "Startup",
      icon: PAGE_ICONS.startup,
      value: autoStart ? "Starts by itself" : "Starts when you press Start",
      content: <OpeningSection />,
    },
    { id: "brain", title: "Voice brain", icon: PAGE_ICONS.brain, content: brain },
    {
      id: "threads",
      title: "New threads",
      icon: PAGE_ICONS.threads,
      value: delegates.model === null ? "Same as the brain" : (delegates.modelName ?? "Custom"),
      content: <NewThreadsSection />,
    },
    {
      id: "sound",
      title: "Sound & mic",
      icon: PAGE_ICONS.sound,
      value: speechLine,
      content: (
        <>
          <SoundSection />
          <SpeechSection />
          <CreditsSection />
        </>
      ),
    },
    {
      id: "themes",
      title: "Themes",
      icon: PAGE_ICONS.themes,
      value: LOOK_NAMES[look],
      content: <ThemeSection />,
    },
    {
      id: "canvas",
      title: "Canvas",
      icon: PAGE_ICONS.canvas,
      value: canvas,
      content: <CanvasRows />,
    },
    labsPage(labs),
  ];
}

/** The settings sheet with these pages, its tab button in `tabHost`. */
export function SharedSettings(props: { readonly tabHost: HTMLElement }) {
  return <VoiceSettings tabHost={props.tabHost} pages={useSettingsPages()} />;
}
