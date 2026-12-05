import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts";
import { memo, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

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
 * scrolls. Uncontrolled textarea + synchronous grown-layout switching keeps typing at zero React
 * re-renders per keystroke and instant single-frame growth/shrink.
 */
export const Composer = memo(function Composer(props: {
  readonly onSend: (text: string, images: ReadonlyArray<File>, files: ReadonlyArray<VoiceFileRef>) => boolean;
  /** T3 takes files (the app); without it, pictures only. */
  readonly canUpload: boolean;
  readonly addRef: (add: AddFiles | null) => void;
}) {
  const [hasText, setHasText] = useState(false);
  const [picked, setPicked] = useState<ReadonlyArray<Picked>>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const grownRef = useRef(false);
  const pickedRef = useRef<ReadonlyArray<Picked>>(picked);
  pickedRef.current = picked;
  const [aborts] = useState(() => new Map<string, () => void>());

  // CSS `field-sizing: content` resizes natively without JS reflows where supported.
  const sizesItself = useRef(typeof CSS !== "undefined" && CSS.supports("field-sizing", "content"));
  // Single-line scrollHeight ceiling (measured once on mount; fallback 46px matches 36px field + 22px line).
  const singleLineMaxRef = useRef(46);

  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    const style = getComputedStyle(field);
    const lh = Number.parseFloat(style.lineHeight) || 22;
    const padY = (Number.parseFloat(style.paddingTop) || 7) + (Number.parseFloat(style.paddingBottom) || 7);
    singleLineMaxRef.current = Math.max(40, Math.round(lh * 1.45 + padY));
  }, []);

  // Keep `data-grown` in sync when attachments are added or removed.
  useLayoutEffect(() => {
    formRef.current?.toggleAttribute("data-grown", grownRef.current || picked.length > 0);
  }, [picked.length]);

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
      for (const item of pickedRef.current) {
        if (item.kind === "image") URL.revokeObjectURL(item.url);
      }
    },
    [],
  );

  const syncField = (field: HTMLTextAreaElement) => {
    const value = field.value;
    const nextHasText = value.trim() !== "";
    setHasText((prev) => (prev === nextHasText ? prev : nextHasText));

    if (!sizesItself.current) {
      if (value === "") {
        field.style.height = "";
      } else {
        field.style.height = "auto";
        field.style.height = `${field.scrollHeight}px`;
      }
    }

    // Flip `data-grown` synchronously inside the input event (before paint):
    // fast paths avoid layout reads on empty, multiline, or short single-line input.
    let nextGrown = grownRef.current;
    if (value === "") {
      nextGrown = false;
    } else if (!nextGrown) {
      if (value.includes("\n")) {
        nextGrown = true;
      } else if (value.length >= 20 && field.scrollHeight > singleLineMaxRef.current) {
        nextGrown = true;
      }
    }
    if (nextGrown !== grownRef.current) {
      grownRef.current = nextGrown;
      formRef.current?.toggleAttribute("data-grown", nextGrown || pickedRef.current.length > 0);
    }
  };

  const files = picked.filter((item) => item.kind === "file");
  const uploading = files.some((item) => item.ref === null && item.error === null);
  const ready =
    !uploading && (hasText || picked.some((item) => item.kind === "image" || item.ref !== null));

  const submit = () => {
    if (!ready) return;
    const field = fieldRef.current;
    const text = field?.value.trim() ?? "";
    const ok = props.onSend(
      text,
      picked.flatMap((item) => (item.kind === "image" ? [item.file] : [])),
      files.flatMap((item) => (item.ref === null ? [] : [item.ref])),
    );
    if (!ok) {
      setProblem("Not sent");
      return;
    }
    for (const item of picked) if (item.kind === "image") URL.revokeObjectURL(item.url);
    setPicked([]);
    if (field) {
      field.value = "";
      if (!sizesItself.current) field.style.height = "";
    }
    grownRef.current = false;
    formRef.current?.toggleAttribute("data-grown", false);
    setHasText(false);
    setProblem(null);
  };

  return (
    <form
      ref={formRef}
      className="v3-composer"
      data-v3-composer=""
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <button
        type="button"
        className="v3-plus"
        data-cut=""
        data-v3-plus=""
        aria-label="Attach pictures or files"
        onClick={() => fileRef.current?.click()}
      >
        <Icon name="plus" />
      </button>
      <div className="v3-composer-box" data-cut="" data-v3-composer-box="">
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
          placeholder="Message lalala"
          aria-label="Message lalala"
          enterKeyHint="send"
          onInput={(event) => syncField(event.currentTarget)}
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
          type="submit"
          className="v3-send"
          data-cut=""
          data-ready={ready ? "" : undefined}
          aria-label="Send"
          disabled={!ready}
        >
          <Icon name="arrow-up" />
        </button>
        {problem !== null ? (
          <p className="v3-problem" role="status">
            {problem}
          </p>
        ) : null}
      </div>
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
    </form>
  );
});
