// The top bar's "…" menu, loaded on first open.
import { useEffect, useRef, useState } from "react";

import { openVoiceSettings } from "../settingsOpen";
import { Icon, type IconName } from "./Icon";
import { openTab } from "./stores";

type MenuItem = {
  readonly id: string;
  readonly icon: IconName;
  readonly label: string;
  readonly hint?: string;
  readonly run: () => void | Promise<void>;
};

export default function Menu({
  onCompact,
  onClose,
}: {
  readonly onCompact: () => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes on a press outside or Escape (document listeners)
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const wrap = ref.current?.parentElement;
      if (wrap && !wrap.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const items: MenuItem[] = [
    {
      id: "compact",
      icon: "fold-vertical",
      label: "Compact chat",
      hint: "Keeps a summary",
      run: async () => {
        openTab("chat");
        if (!(await onCompact())) setProblem("Nothing to compact yet");
        else onClose();
      },
    },
    {
      id: "reset",
      icon: "rotate-ccw",
      label: confirmReset ? "Tap again: start clean" : "Reset chat",
      hint: confirmReset ? "Old chat stays in T3" : "Start clean",
      run: async () => {
        if (!confirmReset) return setConfirmReset(true);
        const response = await fetch("/__lalala/t3/reset", { method: "POST" }).catch(() => null);
        if (response?.ok) {
          openTab("chat");
          onClose();
        } else {
          const body = (await response?.json().catch(() => ({}))) as { error?: string } | undefined;
          setProblem(body?.error ?? "Couldn't reach lalala");
          setConfirmReset(false);
        }
      },
    },
    {
      id: "models",
      icon: "plug",
      label: "Models and connections",
      run: () => {
        openVoiceSettings("Connection");
        onClose();
      },
    },
    {
      id: "settings",
      icon: "settings",
      label: "Settings",
      run: () => {
        openVoiceSettings("");
        onClose();
      },
    },
  ];
  return (
    <div className="v3-menu" ref={ref} role="menu" data-cut="" data-v3-menu="">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          data-v3-menu-item={item.id}
          data-hot={item.id === "reset" && confirmReset ? "" : undefined}
          onClick={() => void item.run()}
        >
          <Icon name={item.icon} />
          <span>{item.label}</span>
          {item.hint ? <small>{item.hint}</small> : null}
        </button>
      ))}
      {problem !== null ? <p className="v3-problem">{problem}</p> : null}
    </div>
  );
}
