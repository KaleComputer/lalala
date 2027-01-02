// What a brain-thread row carries to the page besides its words, shaped the same by the app's
// bridge (vite/t3bridge.mjs) and lalala.talk's browser harness (./browser.ts). Pure and import-free,
// so the Node bridge and its tests load it as it is.

type RawAttachment = { id?: unknown; type?: unknown; name?: unknown; mimeType?: unknown; sizeBytes?: unknown };

export type RowAttachment = {
  readonly id: string;
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly url: string;
};

export const ATTACHMENT_ID = /^[a-z0-9_-]{1,128}$/i;

/** The pictures and files that went with a message; `urlOf` says where this host's page loads each. */
export const slimAttachments = (attachments: unknown, urlOf: (id: string) => string): RowAttachment[] =>
  (Array.isArray(attachments) ? (attachments as RawAttachment[]) : [])
    .filter(
      (attachment): attachment is RawAttachment & { id: string } =>
        typeof attachment?.id === "string" && ATTACHMENT_ID.test(attachment.id),
    )
    .map((attachment) => ({
      id: attachment.id,
      type: attachment.type === "image" ? "image" : "file",
      name: typeof attachment.name === "string" ? attachment.name : "file",
      mimeType: typeof attachment.mimeType === "string" ? attachment.mimeType : "application/octet-stream",
      sizeBytes: typeof attachment.sizeBytes === "number" ? attachment.sizeBytes : 0,
      url: urlOf(attachment.id),
    }));

/** A reply T3 stopped while it was being written (src/voice/cutReply.ts). */
export const wasCut = (item: { type?: unknown; status?: unknown }) =>
  item.type === "assistant_message" &&
  (item.status === "interrupted" || item.status === "cancelled" || item.status === "failed");

/** A terminal status wins over a stale streaming bit on the same packet. */
export const isStreaming = (item: { type?: unknown; status?: unknown; streaming?: unknown }) =>
  item.streaming === true && !wasCut(item) && !(item.type === "assistant_message" && item.status === "completed");

// The agent threads a brain tool call started or messaged (delegate_task's child, t3_thread_send's
// target): v3's chat links the reply of that run to them.
const AGENT_TOOL = /(?:^|__)(delegate_task|t3_thread_send)$/;
const parsedOutput = (output: unknown): Record<string, unknown> | null => {
  if (typeof output !== "string") return (output as Record<string, unknown> | null | undefined) ?? null;
  try {
    return JSON.parse(output) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/** A delegate's name for the chat's link: its title, else the first line of its task. */
export function delegateTitle(input: { title?: unknown; task?: unknown }): string | null {
  if (typeof input.title === "string" && input.title.trim() !== "") return input.title.trim();
  const line = typeof input.task === "string" ? (input.task.trim().split("\n")[0] ?? "").trim() : "";
  if (line === "") return null;
  return line.length > 70 ? `${line.slice(0, 69).trimEnd()}…` : line;
}

export type AgentThreadLink = { readonly id: string; readonly title: string | null; readonly environmentId: string | null };

type ToolItem = { type?: unknown; status?: unknown; toolName?: unknown; input?: unknown; output?: unknown };

export function agentThreadsOf(item: ToolItem): AgentThreadLink[] | null {
  if (item.type !== "dynamic_tool" || item.status === "failed") return null;
  const tool = AGENT_TOOL.exec(typeof item.toolName === "string" ? item.toolName : "")?.[1];
  if (tool === undefined) return null;
  const input = (item.input ?? {}) as {
    title?: unknown;
    task?: unknown;
    threadId?: unknown;
    environmentId?: unknown;
    target?: { environmentId?: unknown };
  };
  const delegated = tool === "delegate_task";
  const id = delegated
    ? parsedOutput(item.output)?.childThreadId
    : (input.threadId ?? parsedOutput(item.output)?.threadId);
  if (typeof id !== "string" || id === "") return null;
  // A thread on a linked machine (another environment) can't be read from here: the page skips it.
  const environmentId = delegated ? input.target?.environmentId : input.environmentId;
  return [
    {
      id,
      title: delegated ? delegateTitle(input) : null,
      environmentId: typeof environmentId === "string" && environmentId !== "" ? environmentId : null,
    },
  ];
}

type RawProvider = {
  instanceId: string;
  displayName?: string;
  driver: string;
  enabled: boolean;
  installed: boolean;
  models: { slug: string; name: string; capabilities?: { optionDescriptors?: unknown[] } }[];
};

/** The settings' and the top bar's model lists: enabled, installed providers and each model's own options. */
export const slimProviders = (providers: ReadonlyArray<RawProvider>) =>
  providers
    .filter((provider) => provider.enabled && provider.installed && provider.models.length > 0)
    .map((provider) => ({
      instanceId: provider.instanceId,
      name: provider.displayName ?? provider.driver,
      models: provider.models.map((model) => ({
        slug: model.slug,
        name: model.name,
        options: model.capabilities?.optionDescriptors ?? [],
      })),
    }));
