// Standalone stand-in for the fork's src/state/voiceUpload.ts: the tab uploads the file to the
// paired T3 Code itself, through its harness (the app and lalala.talk alike).
type FileRef = {
  readonly type: "file";
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
};
export type VoiceUpload = { readonly done: Promise<FileRef>; readonly abort: () => void };

export function uploadVoiceFile(
  _environmentId: string,
  file: File,
  onProgress: (fraction: number) => void,
): VoiceUpload {
  const mimeType = file.type || "application/octet-stream";
  const name = file.name || "file";
  const harness = globalThis.__lalalaAdapters?.harness;
  if (!harness?.upload) {
    return { done: Promise.reject(new Error("Not paired with T3 Code yet")), abort: () => {} };
  }
  const upload = harness.upload(file, onProgress);
  return {
    done: upload.done.then(({ attachmentId }) => ({
      type: "file" as const,
      id: attachmentId,
      name,
      mimeType,
      sizeBytes: file.size,
    })),
    abort: upload.abort,
  };
}
