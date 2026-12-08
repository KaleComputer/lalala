// The bar's typed send as cards see it (globalThis.__lalalaSendTyped). By default a send out of a
// call starts one, so the reply is spoken (the user, 8 Nov); `{ call: false }` only queues the words
// for the brain: no call, no call view (the Problems card's yes/no/snooze, the user, 8 Dec).

export type SendTypedOptions = {
  /** False: queue the words without starting a call. */
  readonly call?: boolean;
};

export type SendTyped = (text: string, options?: SendTypedOptions) => Promise<boolean>;

export async function typedSend(
  options: SendTypedOptions | undefined,
  deps: {
    readonly inCall: () => boolean;
    readonly startCall: () => unknown;
    readonly send: () => boolean | Promise<boolean>;
  },
): Promise<boolean> {
  if (options?.call !== false && !deps.inCall()) await deps.startCall();
  return deps.send();
}
