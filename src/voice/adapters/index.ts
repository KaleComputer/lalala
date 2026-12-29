import type { OrchestrationV2ProjectedTurnItem } from "../../t3/contracts";
import type { InboxChange } from "../inbox/capture";
import type { TopicChange } from "../topics/model";

/**
 * What differs between the lalala app and lalala.talk, picked once at startup: everything else
 * (chat, canvas, cards, bar, settings, the call and its in-browser speech) is the same code, and
 * both talk to T3 Code through the same harness (./harness/paired.ts). The app keeps layout and
 * settings on its server (src/app/main.tsx), the site in the browser (src/site/adapters.ts).
 * On a global, because the canvas's extras bundle may import only React and its own folder.
 */

/** A document every device of this user shares: the canvas layout, the voice settings. */
export type SharedDoc = "canvas" | "settings";

/**
 * Where shared documents live besides this browser's localStorage (which the stores always keep).
 * Both calls answer what is stored now (newest write wins), or null when nothing is shared.
 */
export type StorageAdapter = {
  /** False: this browser is the only copy, so the stores never poll. */
  readonly shared: boolean;
  read(doc: SharedDoc): Promise<unknown>;
  write(doc: SharedDoc, body: unknown, options?: { readonly leaving?: boolean }): Promise<unknown>;
};

/** The coding harness (T3 Code) the voice works through. */
export type HarnessAdapter = {
  /** The brain's workspace (`t3:<thread id>`), or null while not paired. */
  config(): Promise<{ readonly workspaceRoot: string; readonly model: string | null } | null>;
  /** The brain thread's events (`hello`, `row`, `active`, `asks`, …, src/t3/bridgeState.ts). Returns the unsubscribe. */
  events(listener: (event: unknown) => void): () => void;
  /** One orchestration command for the harness. */
  send(command: unknown): Promise<unknown>;
  /** Whether the harness's link answers right now (a ping round trip); a dead link starts reconnecting. */
  alive?(): Promise<boolean>;
  /**
   * A text file in the brain thread's project, null when it is not there. Only lalala.talk has
   * it: its prebuilt page can't load card code, so the brain writes cards there as files
   * (`[card …]` in its replies, src/voice/brainCards.ts) instead of under src/voice/extras/.
   */
  readFile?(relativePath: string): Promise<string | null>;
  /** Writes a text file there (lalala.talk: the speech bridge's files). */
  writeFile?(relativePath: string, contents: string): Promise<void>;
  /** Runs a command in the brain thread's terminal on that computer, in the project folder. */
  run?(command: string): Promise<void>;
  /** Marks the away inbox (it arrives in the events as `inbox`); `call` says the user is here. */
  inbox?(change: InboxChange | { readonly call: true }): Promise<void>;
  /** Changes the topics (they arrive in the events as `topics`); only where the tab keeps them. */
  topics?(change: TopicChange): Promise<void>;
  /** Settles the active T3 brain thread (same as T3 Code's thread.settle). */
  settle?(): Promise<void>;
  /**
   * Puts one of the user's waiting messages (the events' `queue`) into the running turn now, with
   * T3's own promote-to-steer. Rejects when it still waits; it keeps its place then.
   */
  steer?(messageId: string): Promise<void>;
  /** The paired T3 Code's address, null while unpaired. */
  origin?(): string | null;
  /** Whether this browser is paired with a T3 Code and follows a brain thread there. */
  paired?(): boolean;
  /** The brain thread's model and T3's models. */
  brain?(): Promise<HarnessBrain>;
  /**
   * A fresh brain thread in the same project, on the same model; resolves with its id. The old one
   * stays in T3 Code as it was (Reset chat).
   */
  newBrainThread?(): Promise<string>;
  /** Starts the call's brain over on a fresh thread and follows it (Reset chat). */
  resetBrain?(): Promise<void>;
  /** Sets the brain thread's model and its options; answers as `brain()`. */
  configureBrain?(modelSelection: HarnessModelSelection): Promise<HarnessBrain>;
  /**
   * The brain thread's next older page of history (the chat scrolled to its top); it arrives in
   * the events as `older`. Resolves false when there is nothing older or the page did not come.
   */
  olderHistory?(): Promise<boolean>;
  /** An agent thread's latest messages, or only its title. */
  thread?(threadId: string, options?: { readonly titleOnly?: boolean }): Promise<HarnessThread>;
  /** A message into an agent thread; `messageId` names it (the call matches its reply to it). */
  sendToThread?(threadId: string, text: string, messageId?: string): Promise<void>;
  /**
   * Any thread on the paired T3, live: its rows as the brain's (the chat and the call read them the
   * same way), its title and whether a turn runs, again on every change. Returns the stop.
   */
  watchThread?(threadId: string, listener: (thread: HarnessLiveThread) => void): () => void;
  /** A file for the next message, uploaded to T3. */
  upload?(file: File, onProgress: (fraction: number) => void): {
    readonly done: Promise<{ readonly attachmentId: string }>;
    readonly abort: () => void;
  };
  /** Answers an agent's secret card; what to tell the user when it failed, or null. */
  answerSecret?(input: {
    readonly threadId: string;
    readonly turnItemId: string;
    readonly answer: { readonly type: "decline" } | { readonly type: "save"; readonly secret: string };
  }): Promise<string | null>;
};

export type HarnessModelSelection = {
  readonly instanceId: string;
  readonly model: string;
  readonly options?: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>;
};

export type HarnessBrain = {
  readonly modelSelection: HarnessModelSelection | null;
  readonly defaultModelSelection?: { readonly instanceId: string; readonly model: string } | null;
  readonly providers: ReadonlyArray<{
    readonly instanceId: string;
    readonly name: string;
    readonly models: ReadonlyArray<{ readonly slug: string; readonly name: string; readonly options: ReadonlyArray<unknown> }>;
  }>;
};

export type HarnessThread = {
  readonly id: string;
  readonly title: string | null;
  readonly rows: ReadonlyArray<{
    readonly id: string;
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly at: string | null;
    readonly streaming: boolean;
  }>;
};

/** A thread the chat has open instead of the brain (src/voice/subThread.ts), as `watchThread` gives it. */
export type HarnessLiveThread = {
  readonly id: string;
  readonly title: string | null;
  /** A turn runs on it now. */
  readonly active: boolean;
  readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  /** What is wrong with the link to it, or null while it is up. */
  readonly error: string | null;
};

export type Adapters = {
  readonly storage: StorageAdapter;
  /** The app's way to the brain's card files (its server reads the cards folder); the site's is the harness's. */
  readonly readFile?: (relativePath: string) => Promise<string | null>;
  readonly harness?: HarnessAdapter;
};

declare global {
  var __lalalaAdapters: Adapters | undefined;
}

/** How this host reads a card file the brain wrote (`cards/<id>.html`), if it can. */
export const brainFileReader = () =>
  globalThis.__lalalaAdapters?.harness?.readFile ?? globalThis.__lalalaAdapters?.readFile;

export function installAdapters(adapters: Adapters) {
  globalThis.__lalalaAdapters = adapters;
}
