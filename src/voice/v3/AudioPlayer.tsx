import { type CSSProperties, memo, useCallback, useSyncExternalStore } from "react";

import type { AudioClip } from "../audioTags";
import { StreamerText } from "../streamerMode";
import { Icon } from "./Icon";
import "./audio.css";

type TrackStatus = "idle" | "loading" | "playing" | "paused" | "error";

type TrackState = {
  readonly status: TrackStatus;
  readonly currentTime: number;
  readonly duration: number;
};

const IDLE_STATE: TrackState = { status: "idle", currentTime: 0, duration: 0 };
const MAX_CACHED_TRACKS = 256;

// Single shared HTMLAudioElement created lazily on the first Play tap.
// Zero <audio> nodes, zero fetches, and zero timers exist until the user plays a clip.
let sharedAudio: HTMLAudioElement | null = null;
let activeKey: string | null = null;
let activeUrl = "";
let rafId = 0;

const states = new Map<string, TrackState>();
const listeners = new Map<string, Set<() => void>>();

function notify(key: string) {
  const subs = listeners.get(key);
  if (!subs) return;
  for (const fn of subs) fn();
}

function setState(key: string, next: TrackState) {
  const prev = states.get(key);
  if (
    prev !== undefined &&
    prev.status === next.status &&
    prev.duration === next.duration &&
    Math.abs(prev.currentTime - next.currentTime) < 0.015
  ) {
    return;
  }
  if (!states.has(key) && states.size >= MAX_CACHED_TRACKS) {
    const oldest = states.keys().next().value;
    if (oldest !== undefined && oldest !== activeKey) states.delete(oldest);
  }
  states.set(key, next);
  notify(key);
}

function stopRaf() {
  if (rafId !== 0) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function startRaf() {
  if (rafId !== 0 || typeof requestAnimationFrame !== "function") return;
  const tick = () => {
    rafId = 0;
    const audio = sharedAudio;
    const key = activeKey;
    if (!audio || !key || audio.paused || audio.ended) return;
    const prev = states.get(key) ?? IDLE_STATE;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : prev.duration;
    setState(key, { status: "playing", currentTime: audio.currentTime, duration });
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function ensureAudio(): HTMLAudioElement {
  if (sharedAudio !== null) return sharedAudio;
  const audio = new Audio();
  audio.preload = "none";

  const sync = (statusOverride?: TrackStatus) => {
    const key = activeKey;
    if (!key) return;
    const prev = states.get(key) ?? IDLE_STATE;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : prev.duration;
    const status: TrackStatus =
      statusOverride ??
      (audio.error
        ? "error"
        : audio.ended
          ? "paused"
          : audio.paused
            ? prev.status === "loading"
              ? "loading"
              : "paused"
            : "playing");
    const currentTime = audio.ended ? 0 : audio.currentTime;
    setState(key, { status, currentTime, duration });
  };

  audio.addEventListener("loadedmetadata", () => sync());
  audio.addEventListener("durationchange", () => sync());
  audio.addEventListener("timeupdate", () => sync());
  audio.addEventListener("waiting", () => {
    if (activeKey && !audio.paused) sync("loading");
  });
  audio.addEventListener("playing", () => {
    sync("playing");
    startRaf();
  });
  audio.addEventListener("pause", () => {
    stopRaf();
    if (activeKey && !audio.ended && !audio.error) sync("paused");
  });
  audio.addEventListener("ended", () => {
    stopRaf();
    const key = activeKey;
    if (!key) return;
    const prev = states.get(key) ?? IDLE_STATE;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : prev.duration;
    setState(key, { status: "paused", currentTime: 0, duration });
  });
  audio.addEventListener("error", () => {
    stopRaf();
    const key = activeKey;
    if (!key) return;
    setState(key, { status: "error", currentTime: 0, duration: 0 });
  });

  sharedAudio = audio;
  return audio;
}

function toggleTrack(key: string, url: string) {
  if (url === "") {
    setState(key, { status: "error", currentTime: 0, duration: 0 });
    return;
  }
  const audio = ensureAudio();
  const prev = states.get(key) ?? IDLE_STATE;

  // Toggle the currently active track.
  if (activeKey === key && activeUrl === url && prev.status !== "error") {
    if (!audio.paused && !audio.ended) {
      audio.pause();
      return;
    }
    if (audio.ended || (prev.duration > 0 && prev.currentTime >= prev.duration - 0.05)) {
      audio.currentTime = 0;
    }
    setState(key, { status: prev.duration > 0 ? "playing" : "loading", currentTime: audio.currentTime, duration: prev.duration });
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {
        if (activeKey === key) setState(key, { status: "error", currentTime: 0, duration: prev.duration });
      });
    }
    return;
  }

  // Stop any previously active track so only one ever plays at a time.
  if (activeKey !== null && activeKey !== key) {
    stopRaf();
    const oldKey = activeKey;
    const oldState = states.get(oldKey) ?? IDLE_STATE;
    const oldTime = !audio.ended && Number.isFinite(audio.currentTime) ? audio.currentTime : oldState.currentTime;
    const oldDur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : oldState.duration;
    // Clear activeKey before pause() so the pause listener does not double-write.
    activeKey = null;
    audio.pause();
    if (oldState.status === "playing" || oldState.status === "loading") {
      setState(oldKey, { status: "paused", currentTime: oldTime, duration: oldDur });
    }
  }

  // Switch to the newly requested track and start loading lazily.
  activeKey = key;
  activeUrl = url;
  const resumeAt = prev.duration > 0 && prev.currentTime > 0 && prev.currentTime < prev.duration - 0.05 ? prev.currentTime : 0;
  setState(key, { status: "loading", currentTime: resumeAt, duration: prev.duration });

  audio.src = url;
  audio.load();
  if (resumeAt > 0) {
    const seekOnce = () => {
      if (activeKey === key && Number.isFinite(audio.duration) && resumeAt < audio.duration) {
        audio.currentTime = resumeAt;
      }
      audio.removeEventListener("loadedmetadata", seekOnce);
    };
    audio.addEventListener("loadedmetadata", seekOnce);
  }
  const playPromise = audio.play();
  if (playPromise && typeof playPromise.catch === "function") {
    playPromise.catch(() => {
      if (activeKey === key) setState(key, { status: "error", currentTime: 0, duration: prev.duration });
    });
  }
}

function seekTrack(key: string, seconds: number) {
  const prev = states.get(key) ?? IDLE_STATE;
  if (prev.duration <= 0) return;
  const clamped = Math.max(0, Math.min(prev.duration, seconds));
  if (activeKey === key && sharedAudio !== null) {
    try {
      sharedAudio.currentTime = clamped;
    } catch {
      // Ignore if metadata not ready yet.
    }
  }
  setState(key, { ...prev, currentTime: clamped });
}

function subscribeTrack(key: string, listener: () => void) {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);
  return () => {
    const cur = listeners.get(key);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) listeners.delete(key);
  };
}

function getTrackState(key: string): TrackState {
  return states.get(key) ?? IDLE_STATE;
}

export function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

export const AudioPlayer = memo(function AudioPlayer({
  trackKey,
  clip,
}: {
  readonly trackKey: string;
  readonly clip: AudioClip;
}) {
  const subscribe = useCallback((listener: () => void) => subscribeTrack(trackKey, listener), [trackKey]);
  const snapshot = useCallback(() => getTrackState(trackKey), [trackKey]);
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);

  const playing = state.status === "playing";
  const loading = state.status === "loading";
  const errored = state.status === "error";
  const canScrub = state.duration > 0;
  const progress = canScrub ? Math.min(100, Math.max(0, (state.currentTime / state.duration) * 100)) : 0;

  const timeText = errored
    ? "ERR"
    : loading
      ? "LOAD"
      : canScrub
        ? `${formatAudioTime(state.currentTime)} / ${formatAudioTime(state.duration)}`
        : (clip.duration ?? "--:--");

  return (
    <div
      className="v3-audio"
      data-cut=""
      data-v3-audio=""
      data-state={state.status}
      data-src={clip.src}
    >
      <button
        type="button"
        className="v3-audio-btn"
        data-v3-audio-toggle=""
        aria-label={playing ? `Pause ${clip.label}` : `Play ${clip.label}`}
        aria-pressed={playing}
        onClick={() => toggleTrack(trackKey, clip.url)}
      >
        <Icon name={playing ? "pause" : "play"} size={14} />
      </button>
      <div className="v3-audio-body">
        <div className="v3-audio-head">
          <i className="v3-audio-dot" aria-hidden="true" />
          <span className="v3-audio-label" title={clip.label}>
            <StreamerText text={clip.label} />
          </span>
          <time className="v3-audio-time" data-v3-audio-time="">
            {timeText}
          </time>
        </div>
        <div className="v3-audio-scrub" style={{ "--p": `${progress}%` } as CSSProperties}>
          <div className="v3-audio-rail" aria-hidden="true">
            <div className="v3-audio-fill" />
            {canScrub ? <div className="v3-audio-head-mark" /> : null}
          </div>
          <input
            type="range"
            className="v3-audio-range"
            data-v3-audio-scrub=""
            aria-label={`Seek ${clip.label}`}
            min={0}
            max={canScrub ? state.duration : 100}
            step={0.05}
            value={canScrub ? state.currentTime : 0}
            disabled={!canScrub}
            onChange={(event) => seekTrack(trackKey, Number(event.currentTarget.value))}
          />
        </div>
      </div>
    </div>
  );
});

export function AudioList({
  entryId,
  clips,
}: {
  readonly entryId: string;
  readonly clips: ReadonlyArray<AudioClip>;
}) {
  if (clips.length === 0) return null;
  return (
    <div className="v3-audio-list" data-v3-audio-list="">
      {clips.map((clip) => {
        const trackKey = `${entryId}:${clip.id}`;
        return <AudioPlayer key={trackKey} trackKey={trackKey} clip={clip} />;
      })}
    </div>
  );
}
