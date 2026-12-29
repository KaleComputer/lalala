// The tab's own link to the user's T3 Code, the same in the app and on lalala.talk: the chat, the
// call, the agents and the brain's model go from this browser straight to the T3 Code it is paired
// with (Settings → Connection), never through a server. Pairing (or another thread) later swaps
// what it follows underneath its listeners instead of installing a new one.
import { useSyncExternalStore } from "react";

import type { HarnessAdapter } from "..";
import { onVoiceSettingsClosed } from "../../settingsOpen";
import { settingsShared, syncedSettings, updateSynced } from "../../settingsStore";
import { browserBrain, browserHarness } from "./browser";
import { type Session, forgetSession, readSession, saveBrainThread } from "./t3";

type Listener = (event: unknown) => void;

let current: HarnessAdapter | null = browserBrain() ? browserHarness() : null;
let version = 0;
// The brain version whose call starts as soon as it mounts (see followBrainThread).
let startsWith = -1;
let callOnConnect = false;
const subscriptions = new Map<Listener, () => void>();
const brainListeners = new Set<() => void>();

const UNPAIRED_TEXT = "Not paired with T3 Code yet";
const UNPAIRED = { type: "hello", connected: false, error: null, workspaceRoot: null, shell: null, rows: [] };

function follow(next: HarnessAdapter | null, startCall = false) {
  current = next;
  version += 1;
  startsWith = startCall ? version + 1 : -1;
  for (const [listener, stop] of subscriptions) {
    stop();
    subscriptions.set(listener, next ? next.events(listener) : () => {});
    if (!next) listener(UNPAIRED);
  }
  for (const listener of brainListeners) listener();
  // Paired (or unpaired) now: whether your computer can do the speech is asked again.
  void import("../../browserSpeech/browser").then(({ refreshComputerSpeech }) => refreshComputerSpeech());
}

export const pairedHarness: HarnessAdapter = {
  config: () => current?.config() ?? Promise.resolve(null),
  alive: () => current?.alive?.() ?? Promise.resolve(true),
  events(listener) {
    subscriptions.set(listener, current ? current.events(listener) : () => {});
    return () => {
      subscriptions.get(listener)?.();
      subscriptions.delete(listener);
    };
  },
  send(command) {
    if (!current) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.send(command);
  },
  readFile(relativePath) {
    if (!current?.readFile) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.readFile(relativePath);
  },
  writeFile(relativePath, contents) {
    if (!current?.writeFile) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.writeFile(relativePath, contents);
  },
  run(command) {
    if (!current?.run) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.run(command);
  },
  inbox(change) {
    if (!current?.inbox) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.inbox(change);
  },
  topics(change) {
    if (!current?.topics) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.topics(change);
  },
  settle() {
    if (!current?.settle) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.settle();
  },
  steer(messageId) {
    if (!current?.steer) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.steer(messageId);
  },
  origin: () => current?.origin?.() ?? null,
  paired: () => current !== null,
  async resetBrain() {
    const session = readSession();
    if (!current?.newBrainThread || session === null) throw new Error(UNPAIRED_TEXT);
    followBrainThread(session, await current.newBrainThread());
  },
  configureBrain(modelSelection) {
    if (!current?.configureBrain) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.configureBrain(modelSelection);
  },
  brain() {
    if (!current?.brain) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.brain();
  },
  olderHistory: () => current?.olderHistory?.() ?? Promise.resolve(false),
  thread(threadId, options) {
    if (!current?.thread) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.thread(threadId, options);
  },
  sendToThread(threadId, text, messageId) {
    if (!current?.sendToThread) return Promise.reject(new Error(UNPAIRED_TEXT));
    return current.sendToThread(threadId, text, messageId);
  },
  watchThread(threadId, listener) {
    if (!current?.watchThread) {
      listener({ id: threadId, title: null, active: false, rows: [], error: UNPAIRED_TEXT });
      return () => {};
    }
    return current.watchThread(threadId, listener);
  },
  upload(file, onProgress) {
    if (!current?.upload) return { done: Promise.reject(new Error(UNPAIRED_TEXT)), abort: () => {} };
    return current.upload(file, onProgress);
  },
  answerSecret(input) {
    if (!current?.answerSecret) return Promise.resolve(UNPAIRED_TEXT);
    return current.answerSecret(input);
  },
};

const callLive = () =>
  (document.querySelector<HTMLElement>("[data-lalala-presence]")?.dataset.voiceState ?? "off") !== "off";

/** The call button was tapped before pairing: the call starts once Connection is set up. */
export const wantCallOnConnect = (want: boolean) => {
  callOnConnect = want;
};
// Closing the settings without connecting drops the tap's intent; the gear never starts a call.
onVoiceSettingsClosed(() => wantCallOnConnect(false));

/**
 * The call talks to this thread on the paired T3 from now on. Its call starts right away when the
 * call button led here, or keeps going when one was live on the previous thread. Says whether a call runs.
 */
export function followBrainThread(session: Session, threadId: string) {
  const startCall = callOnConnect || callLive();
  callOnConnect = false;
  saveBrainThread(session.origin, threadId);
  // Every device's tab follows the same brain: the pick goes into the shared settings.
  if (syncedSettings().brainThread !== threadId) updateSynced({ brainThread: threadId });
  follow(browserHarness(), startCall);
  return startCall;
}

/**
 * Follows the brain thread picked last on any device (the shared settings), when this tab is on
 * another one: a page load is enough after Reset chat or a new thread anywhere. Only where the
 * settings are shared (the app); lalala.talk keeps each browser's own pick.
 */
export function followSharedBrain(): void {
  const shared = settingsShared() ? syncedSettings().brainThread : null;
  const session = readSession();
  if (!shared || !session || browserBrain()?.threadId === shared) return;
  followBrainThread(session, shared);
}

/** Whether this brain version's call starts as soon as it mounts. */
export const callStartsWith = (brainVersion: number) => brainVersion === startsWith;

/** Forgets the pairing: the bar goes back to opening the Connection section. */
export function disconnectBrain() {
  forgetSession();
  follow(null);
}

/** Which brain the call follows: changes on every pairing or thread pick (0 while unpaired). */
export function useBrainVersion() {
  return useSyncExternalStore(
    (listener) => {
      brainListeners.add(listener);
      return () => brainListeners.delete(listener);
    },
    () => (current ? version + 1 : 0),
    () => 0,
  );
}
