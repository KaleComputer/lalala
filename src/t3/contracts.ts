// Standalone stand-in for @t3tools/contracts: only what the copied voice code uses.
export const PROVIDER_SEND_TURN_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const PROVIDER_SEND_TURN_MAX_FILE_BYTES = 50 * 1024 * 1024;
export type ThreadId = string;
export type ConfirmDialogVariant = "default" | "destructive";
export interface ConfirmDialogOptions {
  readonly variant?: ConfirmDialogVariant;
}
/** A picture or file that went with a message, as the page's own route serves it (vite/t3bridge.mjs). */
export type ChatAttachmentRef = {
  readonly id: string;
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly url: string;
};
export type OrchestrationV2ProjectedTurnItem = {
  readonly visibility: "local" | "inherited" | "synthetic";
  readonly item: {
    readonly id: string;
    readonly type: string;
    readonly text: string;
    readonly streaming: boolean;
    readonly parentItemId: string | null;
    readonly messageId?: string | null;
    readonly startedAt: string | null;
    readonly updatedAt: string;
    /** T3's provider retry ("error" items): running while the provider tries its request again. */
    readonly retrying?: boolean;
    /** A reply stopped before it was whole (interruption, cancellation or failure): cutReply.ts. */
    readonly cut?: boolean;
    /** A stream the run moved past without closing. Never flush its tail as a final answer. */
    readonly retired?: boolean;
    /** A user message carrying the brain's rules: their context id (brief.ts). */
    readonly briefId?: string | null;
    /** The run the item belongs to, and what from outside started it, if anything (inbox/capture.ts). */
    readonly runId?: string | null;
    readonly trigger?: unknown;
    /** A user message that went with a new model: the brain's rules go again (brief.ts). */
    readonly modelSwitch?: boolean;
    /** The message's pictures and files (v3's chat). */
    readonly attachments?: ReadonlyArray<ChatAttachmentRef>;
    /** The agent threads this tool call started or messaged (delegate_task, t3_thread_send); null otherwise. */
    readonly agentThreads?: ReadonlyArray<AgentThreadRef> | null;
    /** What the brain sent out with one of the user's send commands (src/voice/sentCommand.ts); null otherwise. */
    readonly sent?: { readonly text: string; readonly file: boolean; readonly path?: string } | null;
    /** Where a user message came from: this app or a bridge (src/voice/mediaRoute.ts); null otherwise. */
    readonly channel?: "app" | "telegram" | null;
  };
};

/** An agent thread a brain tool call named: its id, the title the call gave it, and its machine (null: this one). */
export type AgentThreadRef = {
  readonly id: string;
  readonly title: string | null;
  readonly environmentId?: string | null;
};
