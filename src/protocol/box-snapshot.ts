import { Option, Schema } from "effect";

export const SNAPSHOT_EVENT = "raiden:box-snapshot";

export const SNAPSHOT_HOST = "raiden-box-host" as const;

export const SNAPSHOT_BRIDGE = "raiden-box-bridge" as const;

export const SNAPSHOT_TEXT_CHARS = 20_000;

export const SNAPSHOT_TITLE_CHARS = 200;

const TOKEN_PARAM = String.raw`([?&](?:t|token|access_token|api_key|nonce|sig|signature|key|secret|auth|code|expires|state|raiden_preview)=)[^\s&#]*`;

const CONTROL = new RegExp(
  String.raw`[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]`,
  "gu",
);

const tokenParams = () => new RegExp(TOKEN_PARAM, "giu");

const tidy = (raw: string) =>
  raw
    .replaceAll(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.replaceAll(/[ \t\u00A0]+/gu, " ").trim())
    .join("\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

const redact = (value: string) => value.replaceAll(tokenParams(), "$1…");

export const snapshotText = (raw: string) =>
  clip(redact(tidy(raw.replaceAll(CONTROL, ""))), SNAPSHOT_TEXT_CHARS);

export const snapshotTitle = (raw: string) =>
  clip(redact(tidy(raw.replaceAll(CONTROL, ""))).replaceAll(/\s+/gu, " "), SNAPSHOT_TITLE_CHARS);

const SnapshotMessage = Schema.Struct({
  source: Schema.Literal(SNAPSHOT_BRIDGE),
  type: Schema.Literal("snapshot"),
  title: Schema.String,
  text: Schema.String,
  capturedAt: Schema.Finite,
});

export type SnapshotMessage = typeof SnapshotMessage.Type;

export const decodeSnapshotMessage = Schema.decodeUnknownOption(SnapshotMessage);

const BoxSnapshotDetailSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  text: Schema.String,
  capturedAt: Schema.Finite,
});

export type BoxSnapshotDetail = typeof BoxSnapshotDetailSchema.Type;

export const decodeBoxSnapshotDetail = Schema.decodeUnknownOption(BoxSnapshotDetailSchema);

const CAPTURE_SKEW_MS = 60_000;

export const boxSnapshotOf = (
  event: { readonly origin: string; readonly source: unknown; readonly data: unknown },
  bound: { readonly id: string; readonly origin: string; readonly source: unknown },
) => {
  if (event.origin !== bound.origin) {
    return undefined;
  }

  if (event.source === null || event.source === undefined || event.source !== bound.source) {
    return undefined;
  }

  const decoded = decodeSnapshotMessage(event.data);

  if (Option.isNone(decoded) || decoded.value.capturedAt <= 0) {
    return undefined;
  }

  const now = Date.now();

  return {
    id: bound.id,
    title: snapshotTitle(decoded.value.title),
    text: snapshotText(decoded.value.text),
    capturedAt: Math.min(decoded.value.capturedAt, now + CAPTURE_SKEW_MS),
  };
};

const bridgeSource = (parent: string) => String.raw`(() => {
  if (window.__raidenBoxSnapshot) return;
  window.__raidenBoxSnapshot = true;
  if (!window.parent || window.parent === window) return;

  const HOST = "${SNAPSHOT_HOST}";
  const BRIDGE = "${SNAPSHOT_BRIDGE}";
  const TEXT_CHARS = ${SNAPSHOT_TEXT_CHARS};
  const TITLE_CHARS = ${SNAPSHOT_TITLE_CHARS};
  const TOKEN = new RegExp(${JSON.stringify(TOKEN_PARAM)}, "gi");
  const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;

  const PARENT = ${JSON.stringify(parent)};

  let sent = "";
  let timer = 0;
  let tries = 0;

  const tidy = (raw) =>
    String(raw || "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

  const clip = (value, max) => (value.length > max ? value.slice(0, max - 1) + "\u2026" : value);

  const clean = (raw, max) =>
    clip(tidy(String(raw || "").replace(CONTROL, "")).replace(TOKEN, "$1\u2026"), max);

  const read = () => {
    if (document.visibilityState !== "visible") return null;
    if (!document.body) return null;
    if (document.body.getClientRects().length === 0) return null;
    const text = clean(document.body.innerText || "", TEXT_CHARS);
    const pending = text === "" && String(document.body.textContent || "").trim() !== "";
    return { text: text, pending: pending };
  };

  const post = (payload) => {
    try {
      window.parent.postMessage(payload, PARENT);
    } catch {}
  };

  const emit = (force) => {
    const read0 = read();
    if (read0 === null) return;
    if (read0.pending && tries < 3) {
      tries += 1;
      setTimeout(() => emit(true), 500);
      return;
    }
    tries = 0;
    const text = read0.text;
    const title = clean(document.title || "", TITLE_CHARS);
    const key = title + "\u0000" + text;
    if (!force && key === sent) return;
    sent = key;
    post({
      source: BRIDGE,
      type: "snapshot",
      title: title,
      text: text,
      capturedAt: Date.now(),
    });
  };

  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      emit(false);
    }, 600);
  };

  window.addEventListener("message", (event) => {
    if (event.origin !== PARENT) return;
    if (!event.source || event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.source !== HOST) return;
    if (data.type === "snapshot") {
      sent = "";
      emit(true);
    }
  });

  const start = () => {
    emit(true);
    if (typeof MutationObserver === "function" && document.documentElement) {
      new MutationObserver(schedule).observe(document.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    }
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") emit(true);
  });
  window.addEventListener("pageshow", () => emit(true));

  if (document.readyState === "complete") {
    start();
  } else {
    window.addEventListener("load", start, { once: true });
  }
})();`;

export const parentOrigin = (value: string | undefined) => {
  const raw = value?.trim() ?? "";

  if (raw === "") {
    return undefined;
  }

  try {
    const url = new URL(raw);

    const local =
      url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");

    return url.origin === raw && (url.protocol === "https:" || local) ? url.origin : undefined;
  } catch {
    return undefined;
  }
};

export const boxSnapshotTag = (parent: string) =>
  `<script data-raiden-box-snapshot="1" data-raiden-parent="${parent}">${bridgeSource(parent)}</script>`;
