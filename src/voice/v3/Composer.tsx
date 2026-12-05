import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts";
import { memo, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { randomUUID } from "~/lib/ids";
import type { VoiceFileRef } from "../VoiceInput";
import { Icon } from "./Icon";
import { releaseUnsentImageUrl, rememberSentImages, retainLocalImageUrl } from "./imageCache";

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
const BASE_HEIGHT = 36;
// A phone's Enter makes a new line (its send is the button); a keyboard's sends, Shift+Enter breaks.
const coarse = () => window.matchMedia("(pointer: coarse)").matches;

/** O(1) fast check for non-whitespace text without allocating a trimmed copy of long drafts. */
function hasNonWhitespace(value: string): boolean {
  const len = value.length;
  if (len === 0) return false;
  const c0 = value.charCodeAt(0);
  if (c0 > 32 && c0 < 127) return true;
  const c1 = value.charCodeAt(len - 1);
  if (c1 > 32 && c1 < 127) return true;
  return /\S/.test(value);
}

let sharedMeasureCtx: CanvasRenderingContext2D | null | undefined;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (sharedMeasureCtx !== undefined) return sharedMeasureCtx;
  if (typeof document === "undefined") {
    sharedMeasureCtx = null;
    return null;
  }
  const canvas = document.createElement("canvas");
  sharedMeasureCtx = canvas.getContext("2d");
  return sharedMeasureCtx;
}

/** Files dropped anywhere on the chat land here (the chat calls it). */
export type AddFiles = (files: ReadonlyArray<File>) => void;

/**
 * The chat's one field: a wine plate that grows with the text to about 40% of the screen, then
 * scrolls. Completely isolated from React during typing (native DOM listeners, direct send-button
 * DOM sync, strict CSS containment, cached canvas text measurement) so every keystroke runs with
 * zero React renders and zero DOM layout reads on the hot path.
 */
export const Composer = memo(function Composer(props: {
  readonly onSend: (text: string, images: ReadonlyArray<File>, files: ReadonlyArray<VoiceFileRef>) => boolean;
  /** T3 takes files (the app); without it, pictures only. */
  readonly canUpload: boolean;
  readonly addRef: (add: AddFiles | null) => void;
}) {
  const [picked, setPicked] = useState<ReadonlyArray<Picked>>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const sendBtnRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const hasTextRef = useRef(false);
  const filledRef = useRef(false);
  const grownRef = useRef(false);
  const atMaxRef = useRef(false);
  const curHeightRef = useRef(BASE_HEIGHT);
  const lastLenRef = useRef(0);
  const segStartRef = useRef(0);
  const composingRef = useRef(false);

  const metricsRef = useRef({
    singleWidth: 260,
    grownWidth: 320,
    safeSingleCols: 22,
    safeGrownCols: 28,
    lineHeight: 22,
    maxHeight: 320,
    font: '400 16px "Geist", ui-sans-serif, system-ui, -apple-system, sans-serif',
  });

  const pickedRef = useRef<ReadonlyArray<Picked>>(picked);
  pickedRef.current = picked;
  const [aborts] = useState(() => new Map<string, () => void>());

  const files = picked.filter((item) => item.kind === "file");
  const uploading = files.some((item) => item.ref === null && item.error === null);
  const hasReadyAttachment = picked.some((item) => item.kind === "image" || item.ref !== null);
  const attachmentStateRef = useRef({ uploading, hasReadyAttachment });
  attachmentStateRef.current = { uploading, hasReadyAttachment };

  const syncSendButton = () => {
    const btn = sendBtnRef.current;
    if (!btn) return;
    const { uploading: busy, hasReadyAttachment: hasAtt } = attachmentStateRef.current;
    const ready = !busy && (hasTextRef.current || hasAtt);
    if (btn.disabled === ready) btn.disabled = !ready;
    btn.toggleAttribute("data-ready", ready);
  };

  // Sync send button & `data-grown` whenever attachments or problem state change (never runs during typing).
  useLayoutEffect(() => {
    formRef.current?.toggleAttribute("data-grown", grownRef.current || picked.length > 0);
    syncSendButton();
  }, [picked.length, uploading, hasReadyAttachment, problem]);

  const measureWidth = (text: string): number => {
    const ctx = getMeasureCtx();
    if (!ctx) return text.length * 10;
    const m = metricsRef.current;
    if (ctx.font !== m.font) ctx.font = m.font;
    return ctx.measureText(text).width;
  };

  const applyGrownHeight = (field: HTMLTextAreaElement, shrink: boolean) => {
    const maxH = metricsRef.current.maxHeight;
    let sh: number;
    if (shrink) {
      const prevScroll = field.scrollTop;
      field.style.height = `${BASE_HEIGHT}px`;
      sh = field.scrollHeight;
      const nextH = Math.min(maxH, Math.max(BASE_HEIGHT, sh));
      curHeightRef.current = nextH;
      atMaxRef.current = sh >= maxH;
      field.style.height = `${nextH}px`;
      if (prevScroll > 0) field.scrollTop = prevScroll;
      return;
    }
    sh = field.scrollHeight;
    if (sh > curHeightRef.current) {
      const nextH = Math.min(maxH, Math.max(BASE_HEIGHT, sh));
      curHeightRef.current = nextH;
      atMaxRef.current = sh >= maxH;
      field.style.height = `${nextH}px`;
    } else if (curHeightRef.current >= maxH) {
      atMaxRef.current = true;
    }
  };

  const syncField = (field: HTMLTextAreaElement) => {
    if (composingRef.current) return;
    const value = field.value;
    const len = value.length;
    const prevLen = lastLenRef.current;
    lastLenRef.current = len;

    const nextFilled = len > 0;
    if (nextFilled !== filledRef.current) {
      filledRef.current = nextFilled;
      formRef.current?.toggleAttribute("data-filled", nextFilled);
    }

    const nextHasText = hasNonWhitespace(value);
    if (nextHasText !== hasTextRef.current) {
      hasTextRef.current = nextHasText;
      syncSendButton();
    }

    if (len === 0) {
      grownRef.current = false;
      atMaxRef.current = false;
      curHeightRef.current = BASE_HEIGHT;
      segStartRef.current = 0;
      if (field.style.height !== "") field.style.height = "";
      formRef.current?.toggleAttribute("data-grown", pickedRef.current.length > 0);
      return;
    }

    const m = metricsRef.current;

    // 1. Single-line fast path: zero DOM reads, zero DOM writes while safely under one line.
    if (!grownRef.current) {
      const appendedOne = len === prevLen + 1;
      if (appendedOne) {
        const ch = value.charCodeAt(len - 1);
        if (ch !== 10 && len <= m.safeSingleCols) return;
        if (ch !== 10 && measureWidth(value) < m.singleWidth - 6) return;
      } else {
        if (len <= m.safeSingleCols && !value.includes("\n")) return;
        if (!value.includes("\n") && measureWidth(value) < m.singleWidth - 6) return;
      }
      grownRef.current = true;
      formRef.current?.toggleAttribute("data-grown", true);
      segStartRef.current = value.lastIndexOf("\n") + 1;
      applyGrownHeight(field, false);
      return;
    }

    // 2. Capped at 40% viewport height: typing forward is 100% zero DOM reads/writes forever.
    if (atMaxRef.current) {
      if (len >= prevLen) return;
      const maxLines = Math.ceil(m.maxHeight / m.lineHeight);
      const minCols = Math.max(12, Math.floor(m.grownWidth / 10));
      if (len > maxLines * minCols * 1.35) return;
      applyGrownHeight(field, true);
      segStartRef.current = value.lastIndexOf("\n") + 1;
      return;
    }

    // 3. Multi-line growing (< maxHeight): only touch DOM layout near an actual line wrap, newline, or deletion.
    if (len === prevLen + 1) {
      const ch = value.charCodeAt(len - 1);
      if (ch === 10) {
        segStartRef.current = len;
        applyGrownHeight(field, false);
        return;
      }
      if (field.selectionStart === len) {
        if (len - segStartRef.current <= m.safeGrownCols) return;
        const seg = value.slice(segStartRef.current);
        if (measureWidth(seg) < m.grownWidth - 18) return;
        const prevH = curHeightRef.current;
        applyGrownHeight(field, false);
        if (curHeightRef.current > prevH) {
          const lastSpace = value.lastIndexOf(" ");
          segStartRef.current = lastSpace > segStartRef.current ? lastSpace + 1 : len;
        }
        return;
      }
      applyGrownHeight(field, false);
      return;
    }

    if (len > prevLen) {
      segStartRef.current = value.lastIndexOf("\n") + 1;
      applyGrownHeight(field, false);
      return;
    }

    // Deletion/cut: shrink smoothly if lines were removed.
    applyGrownHeight(field, true);
    segStartRef.current = value.lastIndexOf("\n") + 1;
  };

  // Measure cached geometry once on mount and on container/viewport resize (never per keystroke).
  useLayoutEffect(() => {
    const box = boxRef.current;
    const field = fieldRef.current;
    if (!box || !field) return;
    const updateMetrics = () => {
      const style = getComputedStyle(field);
      const fontSize = Number.parseFloat(style.fontSize) || 16;
      const lineHeight = Number.parseFloat(style.lineHeight) || 22;
      const fontFamily = style.fontFamily || "ui-sans-serif, system-ui, -apple-system, sans-serif";
      const boxWidth = box.clientWidth || Math.max(200, window.innerWidth - 90);
      // Single-line box: 14px left + 8px right + 8px gap + 36px send + 4px field horizontal padding = 70px.
      const singleWidth = Math.max(80, boxWidth - 70);
      // Grown box: 14px left + 8px right + 4px field horizontal padding = 26px.
      const grownWidth = Math.max(120, boxWidth - 26);
      const vvH = window.visualViewport?.height;
      const vh = typeof vvH === "number" && vvH > 0 ? vvH : window.innerHeight;
      const kbdOpen = window.innerHeight - vh > 100;
      const maxHeight = kbdOpen ? Math.max(96, Math.floor(vh * 0.32)) : Math.max(120, Math.floor(vh * 0.4));
      metricsRef.current = {
        singleWidth,
        grownWidth,
        safeSingleCols: Math.max(10, Math.floor(singleWidth / (fontSize * 0.72))),
        safeGrownCols: Math.max(14, Math.floor(grownWidth / (fontSize * 0.72))),
        lineHeight,
        maxHeight,
        font: `400 ${fontSize}px ${fontFamily}`,
      };
      if (grownRef.current && field.value.length > 0) {
        applyGrownHeight(field, true);
      }
    };
    updateMetrics();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(updateMetrics) : null;
    ro?.observe(box);
    const vv = window.visualViewport;
    window.addEventListener("resize", updateMetrics, { passive: true });
    vv?.addEventListener("resize", updateMetrics, { passive: true });
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", updateMetrics);
      vv?.removeEventListener("resize", updateMetrics);
    };
  }, []);

  const update = (id: string, change: (item: Picked & { kind: "file" }) => Picked) =>
    setPicked((current) => current.map((item) => (item.id === id && item.kind === "file" ? change(item) : item)));

  const free = (item: Picked) => {
    if (item.kind === "image") releaseUnsentImageUrl(item.file, item.url);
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

  const add = async (incoming: ReadonlyArray<File>) => {
    if (incoming.length === 0) return;
    setProblem(null);
    const next: Picked[] = [];
    for (const file of incoming) {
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
      next.push({ id: randomUUID(), kind: "image", file: result.file, url: retainLocalImageUrl(result.file) });
    }
    setPicked((current) => [...current, ...next]);
    fieldRef.current?.focus({ preventScroll: true });
  };
  const addFromOutside = useEffectEvent((incoming: ReadonlyArray<File>) => void add(incoming));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the chat (drops on the list) this field's add
  useEffect(() => {
    props.addRef((incoming) => addFromOutside(incoming));
    return () => props.addRef(null);
  }, [props.addRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- frees running uploads and unsent image URLs when the chat unmounts
  useEffect(
    () => () => {
      for (const abort of aborts.values()) abort();
      for (const item of pickedRef.current) {
        if (item.kind === "image") releaseUnsentImageUrl(item.file, item.url);
      }
    },
    [],
  );

  const submit = useEffectEvent(() => {
    const { uploading: busy, hasReadyAttachment: hasAtt } = attachmentStateRef.current;
    if (busy || (!hasTextRef.current && !hasAtt)) return;
    const field = fieldRef.current;
    const text = field?.value.trim() ?? "";
    const curPicked = pickedRef.current;
    const curImages = curPicked.flatMap((item) => (item.kind === "image" ? [item.file] : []));
    const curFiles = curPicked.flatMap((item) => (item.kind === "file" && item.ref !== null ? [item.ref] : []));
    // Keep decoded blob URLs warm across the pending -> confirmed server message transition.
    if (curImages.length > 0) rememberSentImages(curImages);
    const ok = props.onSend(text, curImages, curFiles);
    if (!ok) {
      setProblem("Not sent");
      return;
    }
    if (curPicked.length > 0) setPicked([]);
    if (field) {
      field.value = "";
      if (field.style.height !== "") field.style.height = "";
    }
    hasTextRef.current = false;
    filledRef.current = false;
    grownRef.current = false;
    atMaxRef.current = false;
    curHeightRef.current = BASE_HEIGHT;
    lastLenRef.current = 0;
    segStartRef.current = 0;
    formRef.current?.toggleAttribute("data-filled", false);
    formRef.current?.toggleAttribute("data-grown", false);
    syncSendButton();
    setProblem(null);
  });

  // Bind native DOM input/keyboard/IME/paste listeners directly to the textarea so keystrokes never
  // enter React's bubble SyntheticEvent dispatcher or trigger React renders.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds native DOM listeners on the uncontrolled textarea
  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;

    const isShortcut = (event: KeyboardEvent) =>
      event.ctrlKey || event.altKey || event.metaKey || event.key === "Escape";

    const onInput = (event: Event) => {
      event.stopPropagation();
      syncField(field);
    };
    const onStop = (event: Event) => {
      event.stopPropagation();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !composingRef.current && !coarse()) {
        event.preventDefault();
        event.stopPropagation();
        submit();
        return;
      }
      if (!isShortcut(event)) event.stopPropagation();
    };
    const onKeyPass = (event: KeyboardEvent) => {
      if (!isShortcut(event)) event.stopPropagation();
    };
    const onCompStart = (event: Event) => {
      composingRef.current = true;
      if (!filledRef.current) {
        filledRef.current = true;
        formRef.current?.toggleAttribute("data-filled", true);
      }
      event.stopPropagation();
    };
    const onCompEnd = (event: Event) => {
      composingRef.current = false;
      event.stopPropagation();
      syncField(field);
    };
    const onPaste = (event: ClipboardEvent) => {
      const pasted = [...(event.clipboardData?.files ?? [])];
      if (pasted.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      addFromOutside(pasted);
    };

    field.addEventListener("input", onInput);
    field.addEventListener("beforeinput", onStop);
    field.addEventListener("keydown", onKeyDown);
    field.addEventListener("keypress", onKeyPass);
    field.addEventListener("keyup", onKeyPass);
    field.addEventListener("compositionstart", onCompStart);
    field.addEventListener("compositionend", onCompEnd);
    field.addEventListener("paste", onPaste);
    return () => {
      field.removeEventListener("input", onInput);
      field.removeEventListener("beforeinput", onStop);
      field.removeEventListener("keydown", onKeyDown);
      field.removeEventListener("keypress", onKeyPass);
      field.removeEventListener("keyup", onKeyPass);
      field.removeEventListener("compositionstart", onCompStart);
      field.removeEventListener("compositionend", onCompEnd);
      field.removeEventListener("paste", onPaste);
    };
  }, []);

  return (
    <div
      ref={formRef}
      className="v3-composer"
      data-v3-composer=""
      role="group"
      aria-label="Message composer"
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
      <div className="v3-composer-frame" data-v3-composer-frame="">
        <div ref={boxRef} className="v3-composer-box" data-cut="" data-v3-composer-box="">
        {picked.length > 0 ? (
          <div className="v3-atts" data-v3-attachments="">
            {picked.map((item) =>
              item.kind === "image" ? (
                <div key={item.id} className="v3-att" data-v3-attachment="image">
                  <img src={item.url} alt="" width={52} height={52} decoding="async" />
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
        <span className="v3-placeholder" aria-hidden="true">
          Message lalala
        </span>
        <textarea
          ref={fieldRef}
          className="v3-field"
          rows={1}
          aria-label="Message lalala"
          enterKeyHint="send"
          autoComplete="off"
        />
        <button
          ref={sendBtnRef}
          type="button"
          className="v3-send"
          data-cut=""
          aria-label="Send"
          onClick={submit}
        >
          <Icon name="arrow-up" />
        </button>
        {problem !== null ? (
          <p className="v3-problem" role="status">
            {problem}
          </p>
        ) : null}
        </div>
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
    </div>
  );
});
