// Standalone: startTurn goes to the paired T3 Code through the tab's harness, in the app and on
// lalala.talk alike (src/voice/adapters/harness/paired.ts).
type Result = { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly error: Error };

export function useOrchestrationCommand(_command: unknown, _options?: unknown) {
  return async ({ input }: { readonly environmentId: string; readonly input: unknown }): Promise<Result> => {
    try {
      const harness = globalThis.__lalalaAdapters?.harness;
      if (!harness) throw new Error("Not paired with T3 Code yet");
      await harness.send(input);
      return { _tag: "Success" };
    } catch (cause) {
      return { _tag: "Failure", error: cause instanceof Error ? cause : new Error(String(cause)) };
    }
  };
}
