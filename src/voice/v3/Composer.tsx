import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { randomUUID } from "~/lib/ids";
import type { VoiceFileRef } from "../VoiceInput";
import { Icon } from "./Icon";

type Picked =
  | { readonly id: string; readonly kind: "image"; readonly file: File; readonly url: string }
  | {
      readonly id: string;
      readonly kind: "file";
      readonly name: string;
      readonly progress: number;
      readonly ref: VoiceFileRef | null;
      readonly error: string | null;
    };

const isImage = (file: File) => file.type.startsWith("image/") || /\.(heic|heif)$/i.test(file.name);
const MAX_FILE_MB = PROVIDER_SEND_TURN_MAX_FILE_BYTES / 1024 / 1024;
// A phone's Enter makes a new line (its send is the button); a keyboard's sends, Shift+Enter breaks.
const coarse = () => window.matchMedia("(pointer: coarse)").matches;

/** Files dropped anywhere on the chat land here (the chat calls it). */
export type AddFiles = (files: ReadonlyArray<File>) => void;

/**
 * The chat's one field: a wine plate that grows with the text to about 40% of the screen, then
 * scrolls. `+` (or a drop, or a paste) adds pictures (made small here, as the bar's input does) and
 * files (uploaded to T3 at once, sent as theirs). Sending puts the words in the outbox; no call starts.
 */
export function Composer(props: {
  readonly onSend: (text: string, images: ReadonlyArray<File>, files: ReadonlyArray<VoiceFileRef>) => boolean;
  /** T3 takes files (the app); without it, pictures only. */
  readonly canUpload: boolean;
  readonly addRef: (add: AddFiles | null) => void;
}) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<ReadonlyArray<Picked>>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [grown, setGrown] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [aborts] = useState(() => new Map<string, () => void>());

  const update = (id: string, change: (item: Picked & { kind: "file" }) => Picked) =>
    setPicked((current) => current.map((item) => (item.id === id && item.kind === "file" ? change(item) : item)));

  const free = (item: Picked) => {
    if (item.kind === "image") URL.revokeObjectURL(item.url);
    else {
      aborts.get(item.id)?.();
      aborts.delete(item.id);
    }
  };

  const startUpload = (file: File): Picked => {
    const id = randomUUID();
    let step = -1;
    let cancelled = false;
    aborts.set(id, () => {
      cancelled = true;
    });
    void import("../../state/voiceUpload").then(({ uploadVoiceFile }) => {
      if (cancelled) return;
      const handle = uploadVoiceFile("standalone", file, (fraction) => {
        const next = Math.floor(fraction * 20);
        if (next === step) return;
        step = next;
        update(id, (item) => ({ ...item, progress: next / 20 }));
      });
      aborts.set(id, handle.abort);
      handle.done.then(
        (ref) => {
          aborts.delete(id);
          update(id, (item) => ({ ...item, ref, progress: 1 }));
        },
        (cause: unknown) => {
          if (!aborts.delete(id)) return;
          const reason = cause instanceof Error && cause.message ? cause.message : "upload failed";
          setProblem(`${file.name || "file"} didn't upload (${reason})`);
          update(id, (item) => ({ ...item, error: reason }));
        },
      );
    });
    return { id, kind: "file", name: file.name || "file", progress: 0, ref: null, error: null };
  };

  const add = async (files: ReadonlyArray<File>) => {
    if (files.length === 0) return;
    setProblem(null);
    const next: Picked[] = [];
    for (const file of files) {
      if (!isImage(file)) {
        if (!props.canUpload) setProblem("Pictures only here");
        else if (file.size === 0) setProblem("Empty file");
        else if (file.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES) setProblem(`File too large (${MAX_FILE_MB} MB max)`);
        else next.push(startUpload(file));
        continue;
      }
      // Made small for the send (HEIC too) by code that loads with the first picture.
      const { prepareImageForAttachment } = await import("~/lib/imageCompression");
      const result = await prepareImageForAttachment(file, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES).catch(
        () => ({ ok: false, reason: "unreadable" }) as const,
      );
      if (!result.ok) {
        setProblem(result.reason === "unreadable" ? "Not a readable image" : "Image too large");
        continue;
      }
      next.push({ id: randomUUID(), kind: "image", file: result.file, url: URL.createObjectURL(result.file) });
    }
    setPicked((current) => [...current, ...next]);
    fieldRef.current?.focus({ preventScroll: true });
  };
  const addFromOutside = useEffectEvent((files: ReadonlyArray<File>) => void add(files));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the chat (drops on the list) this field's add
  useEffect(() => {
    props.addRef((files) => addFromOutside(files));
    return () => props.addRef(null);
  }, [props.addRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- frees the pictures' object URLs and running uploads when the chat goes
  useEffect(
    () => () => {
      for (const abort of aborts.values()) abort();
    },
    [],
  );

  // The field's height follows its text up to its max (40% of the screen, CSS), then it scrolls:
  // CSS's field-sizing where the browser has it, so a key press lays out the field alone; else measured.
  const sizesItself = useRef(typeof CSS !== "undefined" && CSS.supports("field-sizing", "content"));
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field || sizesItself.current) return;
    field.style.height = "0px";
    field.style.height = `${field.scrollHeight}px`;
  }, [text]);
  // More than one line (or pictures over it): the buttons move under the text.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the field's own height (a ResizeObserver), which the browser sets
  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    const lineHeight = Number.parseFloat(getComputedStyle(field).lineHeight) || 22;
    const observer = new ResizeObserver(([entry]) => {
      // Once grown it stays so until the field empties: the wider field must not flip it back.
      if (entry)
        setGrown((was) => entry.contentRect.height > lineHeight * 1.6 || (was && field.value !== ""));
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, []);

  const files = picked.filter((item) => item.kind === "file");
  const uploading = files.some((item) => item.ref === null && item.error === null);
  const ready =
    !uploading && (text.trim() !== "" || picked.some((item) => item.kind === "image" || item.ref !== null));

  const submit = () => {
    if (!ready) return;
    const ok = props.onSend(
      text.trim(),
      picked.flatMap((item) => (item.kind === "image" ? [item.file] : [])),
      files.flatMap((item) => (item.ref === null ? [] : [item.ref])),
    );
    if (!ok) {
      setProblem("Not sent");
      return;
    }
    for (const item of picked) if (item.kind === "image") URL.revokeObjectURL(item.url);
    setPicked([]);
    setText("");
    setProblem(null);
  };

  return (
    <form
      className="v3-composer"
      data-v3-composer=""
      data-cut=""
      data-grown={grown || picked.length > 0 ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {picked.length > 0 ? (
        <div className="v3-atts" data-v3-attachments="">
          {picked.map((item) =>
            item.kind === "image" ? (
              <div key={item.id} className="v3-att" data-v3-attachment="image">
                <img src={item.url} alt="" width={52} height={52} />
                <button
                  type="button"
                  className="v3-att-x"
                  aria-label="Remove picture"
                  onClick={() => {
                    free(item);
                    setPicked((current) => current.filter((other) => other.id !== item.id));
                  }}
                >
                  <Icon name="x" />
                </button>
              </div>
            ) : (
              <div
                key={item.id}
                className="v3-att v3-att-file"
                data-v3-attachment="file"
                data-failed={item.error === null ? undefined : ""}
                title={item.name}
              >
                <Icon name="file-text" size={18} />
                <span>{item.name}</span>
                {item.ref === null && item.error === null ? (
                  <i className="v3-att-progress" style={{ transform: `scaleX(${item.progress})` }} />
                ) : null}
                <button
                  type="button"
                  className="v3-att-x"
                  aria-label="Remove file"
                  onClick={() => {
                    free(item);
                    setPicked((current) => current.filter((other) => other.id !== item.id));
                  }}
                >
                  <Icon name="x" />
                </button>
              </div>
            ),
          )}
        </div>
      ) : null}
      <textarea
        ref={fieldRef}
        className="v3-field"
        rows={1}
        value={text}
        placeholder="Message lalala"
        aria-label="Message lalala"
        enterKeyHint="send"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || coarse()) return;
          event.preventDefault();
          submit();
        }}
        onPaste={(event) => {
          const pasted = [...event.clipboardData.files];
          if (pasted.length === 0) return;
          event.preventDefault();
          void add(pasted);
        }}
      />
      <button
        type="button"
        className="v3-plus"
        aria-label="Attach pictures or files"
        onClick={() => fileRef.current?.click()}
      >
        <Icon name="plus" />
      </button>
      <button
        type="submit"
        className="v3-send"
        data-cut=""
        data-ready={ready ? "" : undefined}
        aria-label="Send"
        disabled={!ready}
      >
        <Icon name="arrow-up" />
      </button>
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        accept={props.canUpload ? undefined : "image/*"}
        onChange={(event) => {
          const chosen = [...(event.target.files ?? [])];
          event.target.value = "";
          void add(chosen);
        }}
      />
      {problem !== null ? (
        <p className="v3-problem" role="status">
          {problem}
        </p>
      ) : null}
    </form>
  );
}
