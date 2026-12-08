import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "@tanstack/react-router";
import { Button } from "@ui-sdk/react/button";
import { Toggle } from "@ui-sdk/react/toggle";

import { CanvasTabs } from "./CanvasSwitcher";
import { AgentsTab } from "./agents/AgentsTab";
import { isFollowing, setFollowing, subscribeFollow } from "./follow";
import { InboxTab } from "./inbox/InboxTab";
import { useUpdateReady } from "./phoneUpdate";
import { SecretAsks } from "./SecretAsk";
import { useSyncedSettings } from "./settingsStore";
import { type VoiceFileUpload, VoiceInput, type VoiceInputSubmit } from "./VoiceInput";
import {
  CONNECTED_HOLD_MS,
  closeVoiceSettings,
  openVoiceSettings,
  type SettingsPage,
  VoiceSettings,
} from "./VoiceSettings";
import { SharedSettings } from "./SettingsPages";
import { voiceLog } from "./voiceLog";
import { type T3Link, useT3Link } from "./t3Link";

import {
  type VoiceBarAnalysis,
  type VoiceBarHeld,
  type VoiceBarModel,
  type VoiceBarState,
  VoiceRoom,
  type VoiceRoomParts,
} from "./VoiceRoom";

export type { VoiceBarAnalysis, VoiceBarHeld, VoiceBarModel, VoiceBarState } from "./VoiceRoom";

/**
 * The tabs over the map (the user, 3 Nov, round 6 B2): Presence's state tab holds only the timer (its
 * glyph stays inside, hidden, so frame.js still finds it), INPUT left of it, and apart from them the lead
 * tab at the bar's left end: UPDATE when a new phone build waits. Moved before createFrame; frame.js still
 * finds each part by its selector.
 */
function makeStatusTab(frameEl: HTMLElement) {
  const tab = frameEl.querySelector<HTMLElement>("[data-tab]");
  const timer = frameEl.querySelector<HTMLElement>("[data-timer]");
  if (tab === null || timer === null) return;
  tab.append(timer);
  // Presence hides both from readers; here the time is the call's visible duration (hidden out of a call).
  tab.removeAttribute("aria-hidden");
  timer.removeAttribute("aria-hidden");
  timer.setAttribute("role", "timer");
  timer.setAttribute("aria-label", "Call time");
  const lead = document.createElement("span");
  lead.className = "lalala-lead";
  // Right to left from the time: input (keyboard), mic, follow toggle, canvases, settings gear, inbox, agents.
  const canvas = document.createElement("span");
  canvas.className = "lalala-canvas-slot";
  const follow = document.createElement("span");
  follow.className = "lalala-follow-slot";
  const input = document.createElement("span");
  input.className = "lalala-input-slot";
  const mic = document.createElement("span");
  mic.className = "lalala-mic-slot";
  const settings = document.createElement("span");
  settings.className = "lalala-settings-slot";
  // Labs' away inbox, left of the gear (empty, and so hidden, while it is off).
  const inbox = document.createElement("span");
  inbox.className = "lalala-inbox-slot";
  // Live Agent Progress & Monitor tab, left of the inbox.
  const agents = document.createElement("span");
  agents.className = "lalala-agents-slot";
  const row = document.createElement("div");
  row.className = "lalala-tabs";
  row.append(agents, inbox, settings, canvas, follow, mic, input, tab);
  // The row's slot: it clips the row at the frame's top edge, so revealed content rises out of it.
  const clip = document.createElement("div");
  clip.className = "lalala-tabs-clip";
  clip.append(row);
  frameEl.append(clip, lead);
}

/** How long a fresh pairing shows Connected before the settings close. */

/**
 * The voice control: Presence's call frame itself (presence/, copied by
 * scripts/lalala-presence-sync.mjs, green instead of red), driven by t3 voice's state and audio.
 * The room is the one tap target (no key: T3's composer is right there).
 */
export function VoiceBar(props: {
  readonly state: VoiceBarState;
  readonly message: string | null;
  readonly disabled: boolean;
  readonly label: string;
  readonly onPress: () => void;
  /** This frame's audio for the wave; null while voice is off. */
  readonly analysis?: () => VoiceBarAnalysis | null;
  /** Bump to show Presence's "stopped" look (a reply cut off by the user). */
  readonly stoppedAt?: number;
  /** Typed text, pictures and files for the voice thread (the input tab); none, no tab. */
  readonly onSubmit?: VoiceInputSubmit;
  /** T3's attachment upload for files in the input; none, pictures only. */
  readonly upload?: VoiceFileUpload | undefined;
  /** A call is on: the row's call tabs are live (out of a call they are empty, inert slots). */
  readonly live?: boolean;
  /** the user's mic is muted; the mic tab shows it and `onMute` flips it. */
  readonly muted?: boolean;
  readonly onMute?: () => void;
  /** The brain compacting its thread: the wave area shows a defrag paced by the estimate. */
  readonly compacting?: {
    readonly active: boolean;
    readonly startedAt: number | null;
    readonly estimateMs: number;
  };
  /** Speech models downloading: a row each in the room; empty while they load from disk; null once ready. */
  readonly models?: ReadonlyArray<VoiceBarModel> | null;
  /** The settings' pages, in place of the app's (lalala.talk shows only what a browser can do). */
  readonly settings?: ReadonlyArray<SettingsPage>;
  /** In a call, the link to T3 dropped and comes back on its own. */
  readonly reconnecting?: boolean;
  /**
   * The host knows T3 Code can't be reached (lalala.talk): out of a call START CALL gives way to
   * CONNECT TO T3 CODE, which calls this; null while connected. Unset, the bar asks the bridge.
   */
  readonly offline?: (() => void) | null;
  /** The platform took the mic away mid-call; a tap on the room takes it back. */
  readonly paused?: boolean;
  /** Auto start waits for a tap: this browser holds sound and the mic back until one (Safari, phones). */
  readonly tapToStart?: boolean;
  /** The user's words waiting in the outbox (voiceOutbox): how many, how many still as sound, the latest's start. */
  readonly held?: VoiceBarHeld | null;
  /** A copy on the canvas's states card (extras/BarStates): its T3 link and UPDATE come from
      here, and it leaves the call's shared thinking sweep alone. */
  readonly preview?: { readonly link: T3Link; readonly topicAt: number };
}) {
  const [lead, setLead] = useState<HTMLElement | null>(null);
  const [micHost, setMicHost] = useState<HTMLElement | null>(null);
  const [inputHosts, setInputHosts] = useState<{
    readonly tab: HTMLElement;
    readonly panel: HTMLElement;
    readonly bar: HTMLElement;
  } | null>(null);
  const [canvasHost, setCanvasHost] = useState<HTMLElement | null>(null);
  const [followHost, setFollowHost] = useState<HTMLElement | null>(null);
  const [settingsHost, setSettingsHost] = useState<HTMLElement | null>(null);
  const [inboxHost, setInboxHost] = useState<HTMLElement | null>(null);
  const [agentsHost, setAgentsHost] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState<HTMLElement | null>(null);
  const onCanvas = useLocation({ select: (location) => location.pathname === "/canvas" });
  const following = useSyncExternalStore(subscribeFollow, isFollowing, () => false);
  const showFollowButton = useSyncedSettings().labs.followButton;
  // Canvases work without T3 Code; only calls need it. Out of a call the call button says so.
  const realLink = useT3Link();
  const link = props.preview?.link ?? realLink;
  const offline =
    (props.offline === undefined ? link === "disconnected" : props.offline !== null) && !props.live;
  // The amber button was tapped: once the pairing links T3, Connected shows for a moment and the
  // settings close onto the normal START CALL. Closing them first drops that intent.
  const closeOnConnectRef = useRef(false);
  const updateReady = useUpdateReady();
  const previewed = props.preview !== undefined;

  // The bar's own parts in the room's markup, before Presence's frame starts (VoiceRoom calls it once).
  const prepare = ({ root, bar, frame }: VoiceRoomParts) => {
    makeStatusTab(frame);
    // Just "Start" on the plate, no power mark (the user, 8 Nov).
    frame.querySelector(".fr-plate")?.replaceChildren("start");
    setLead(root.querySelector<HTMLElement>(".lalala-lead"));
    const inputSlot = root.querySelector<HTMLElement>(".lalala-input-slot");
    setInputHosts(inputSlot === null ? null : { tab: inputSlot, panel: frame, bar });
    // The map square at the body's right end, filled by the canvas (extras/CanvasMap), which this event wakes.
    const map = document.createElement("div");
    map.className = "fr-map";
    map.dataset.lalalaMap = "";
    // Until the canvas's code arrives and says otherwise (CanvasMap); a preview has no canvas to wait for.
    if (!previewed) map.dataset.loading = "";
    (frame.querySelector(".fr-in") ?? frame).append(map);
    setMicHost(root.querySelector<HTMLElement>(".lalala-mic-slot"));
    setFollowHost(root.querySelector<HTMLElement>(".lalala-follow-slot"));
    setCanvasHost(root.querySelector<HTMLElement>(".lalala-canvas-slot"));
    setSettingsHost(root.querySelector<HTMLElement>(".lalala-settings-slot"));
    setInboxHost(root.querySelector<HTMLElement>(".lalala-inbox-slot"));
    setAgentsHost(root.querySelector<HTMLElement>(".lalala-agents-slot"));
    setRoom(root.querySelector<HTMLElement>(".bar-line"));
    document.dispatchEvent(new Event("lalala:bar"));
    return () => {
      setLead(null);
      setInputHosts(null);
      setMicHost(null);
      setFollowHost(null);
      setCanvasHost(null);
      setSettingsHost(null);
      setInboxHost(null);
      setAgentsHost(null);
      setRoom(null);
      document.dispatchEvent(new Event("lalala:bar"));
    };
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the bridge linking T3 (after pairing) closes the settings the amber button opened
  useEffect(() => {
    if (link !== "connected" || !closeOnConnectRef.current) return;
    closeOnConnectRef.current = false;
    const timer = window.setTimeout(closeVoiceSettings, CONNECTED_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [link]);

  return (
    <VoiceRoom
      state={props.state}
      message={props.message}
      disabled={props.disabled}
      label={props.label}
      onPress={props.onPress}
      analysis={props.analysis}
      stoppedAt={props.stoppedAt}
      live={props.live}
      compacting={props.compacting}
      models={props.models}
      reconnecting={props.reconnecting}
      paused={props.paused}
      tapToStart={props.tapToStart}
      held={props.held}
      preview={props.preview === undefined ? undefined : { topicAt: props.preview.topicAt }}
      offline={offline}
      variant="bar"
      prepare={prepare}
    >
      {room !== null && offline
        ? createPortal(
            // Where START CALL sits (the user, 8 Nov: one compact amber button); it opens the pairing.
            <div data-lalala-offline="">
              <Button
                onClick={() => {
                  if (props.offline) return props.offline();
                  closeOnConnectRef.current = true;
                  openVoiceSettings("Connection");
                }}
              >
                Connect to T3 Code
              </Button>
            </div>,
            room,
          )
        : null}
      {inputHosts !== null && props.onSubmit ? (
        <VoiceInput
          tabHost={inputHosts.tab}
          panelHost={inputHosts.panel}
          bar={inputHosts.bar}
          onSubmit={props.onSubmit}
          upload={props.upload}
        />
      ) : null}
      {canvasHost !== null && inputHosts !== null ? (
        <CanvasTabs tabHost={canvasHost} panelHost={inputHosts.panel} bar={inputHosts.bar} />
      ) : null}
      {followHost !== null && onCanvas && showFollowButton
        ? createPortal(
            <Toggle
              data-lalala-follow=""
              data-lalala-tab=""
              data-open={following ? "" : undefined}
              pressed={following}
              aria-label="Follow canvas"
              title={following ? "Follow canvas (on)" : "Follow canvas (off)"}
              onPressedChange={(next) => {
                setFollowing(next);
                voiceLog("user", "follow.toggle", { on: next });
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="4.5" />
                <path d="M12 2.5v3.5M12 18v3.5M2.5 12H6M18 12h3.5" />
              </svg>
            </Toggle>,
            followHost,
          )
        : null}
      {/* Only the real bar: a preview copy (the bar states card) would show and answer it too. */}
      {inputHosts !== null && !previewed ? (
        <SecretAsks host={inputHosts.panel} bar={inputHosts.bar} />
      ) : null}
      {micHost !== null && props.onMute
        ? createPortal(
            <Toggle
              data-lalala-mic=""
              data-lalala-tab=""
              data-muted={props.muted ? "" : undefined}
              pressed={props.muted ?? false}
              aria-label="Mute microphone"
              onPressedChange={props.onMute}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="9" y="2" width="6" height="12" rx="3" />
                <path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4M8 22h8" />
                {props.muted ? <path d="M4 3l16 18" /> : null}
              </svg>
            </Toggle>,
            micHost,
          )
        : null}
      {/* Only the real bar: a preview copy (the bar states card) shows no inbox or agents popover. */}
      {agentsHost !== null && !previewed ? <AgentsTab tabHost={agentsHost} /> : null}
      {inboxHost !== null && !previewed ? <InboxTab tabHost={inboxHost} /> : null}
      {settingsHost !== null ? (
        props.settings ? (
          <VoiceSettings tabHost={settingsHost} pages={props.settings} />
        ) : (
          <SharedSettings tabHost={settingsHost} />
        )
      ) : null}
      {lead !== null && updateReady
        ? createPortal(
            // A newer phone build waits; during a call it applies only on this tap. It fills the lead
            // tab at the bar's left end, on desktop and phone alike (voiceBar.css).
            <Button
              data-lalala-update=""
              aria-label="Update lalala"
              data-agent-confirm="Reloads lalala to its new version, which ends a call in progress"
              onClick={() => {
                voiceLog("system", "reload", { why: "update chip tapped" });
                window.location.reload();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 12a8 8 0 1 1-2.34-5.66" />
                <path d="M20 4v4.5h-4.5" />
              </svg>
            </Button>,
            lead,
          )
        : null}
    </VoiceRoom>
  );
}
