import { Match, Option, Predicate, Schema } from "effect";
import { useSyncExternalStore } from "react";
import type { Origin, Reach as ServerReach } from "../protocol/client.ts";
import { reachOf } from "../protocol/client.ts";
import { BoxRow } from "../protocol/box.ts";
import { Row } from "../protocol/home.ts";

export const OFFLINE_PREF = "raiden:offline";

const IDENTITY_KEY = "raiden:offline:identity";

const EPOCH_KEY = "raiden:offline:epoch";

const CLEARED_KEY = "raiden:offline:cleared";

const DB_NAME = "raiden-offline";

const DB_VERSION = 1;

const ITEMS = "items";

const META = "meta";

const SIDEBAR_KEY = "sidebar";

const ID = /^[A-Za-z0-9_-]{1,64}$/u;

export const MAX_ITEMS = 20;

export const MAX_TEXT = 20_000;

export const MAX_TITLE = 120;

export const MAX_BYTES = 1_500_000;

export const BRIDGE_BYTES = 2 * 1024 * 1024;

export const EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

export const SIDEBAR_ROWS = 300;

export const SIDEBAR_BOXES = 100;

const Json = Schema.MutableJson;

type Json = typeof Json.Type;

const Id = Schema.String.check(Schema.isPattern(ID));

const Kind = Schema.Literals(["chat", "box"]);

export type OfflineKind = typeof Kind.Type;

export type Reach = ServerReach | { readonly kind: "offline" };

export const SavedItem = Schema.Struct({
  id: Id,
  kind: Kind,
  title: Schema.String,
  text: Schema.String,
  truncated: Schema.Boolean,
  savedAt: Schema.Number,
  fresh: Schema.Number,
  pinned: Schema.Boolean,
  position: Schema.Number,
});

export type SavedItem = typeof SavedItem.Type;

const HeldItem = Schema.Struct({
  id: Id,
  kind: Kind,
  title: Schema.String,
  text: Schema.String,
  truncated: Schema.optionalKey(Schema.Boolean),
  savedAt: Schema.Number,
  fresh: Schema.optionalKey(Schema.Number),
  pinned: Schema.Boolean,
  position: Schema.Number,
});

const identityOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ server: Schema.String, principal: Schema.String })),
);

const SidebarCache = Schema.Struct({
  rows: Schema.String,
  boxes: Schema.String,
  projects: Schema.Array(Schema.String),
  savedAt: Schema.Number,
});

export type SidebarCache = typeof SidebarCache.Type;

const sidebarRowsOf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Row)));

const sidebarBoxesOf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(BoxRow)));

export const sidebarRows = (cache: SidebarCache) =>
  Option.getOrElse(sidebarRowsOf(cache.rows), () => []);

export const sidebarBoxes = (cache: SidebarCache) =>
  Option.getOrElse(sidebarBoxesOf(cache.boxes), () => []);

const MetaRow = Schema.Struct({ key: Schema.String, value: SidebarCache });

const Snapshot = Schema.Struct({
  id: Id,
  title: Schema.String,
  text: Schema.String.check(
    Schema.makeFilter((text: string) => text.trim() !== "", { expected: "non-blank text" }),
  ),
  capturedAt: Schema.optionalKey(Schema.Number),
});

export type Snapshot = typeof Snapshot.Type;

export const snapshotOf = Schema.decodeUnknownOption(Snapshot);

export type BridgeMessage =
  | {
      readonly type: "snapshot";
      readonly items: ReadonlyArray<SavedItem>;
      readonly expiresAt: number;
    }
  | { readonly type: "clear" };

type NativeBridge = { readonly postMessage: (message: BridgeMessage) => void };

declare global {
  interface Window {
    readonly webkit?: {
      readonly messageHandlers?: Readonly<Record<string, NativeBridge | undefined>>;
    };
  }
}

const encoder = new TextEncoder();

export const bytesOf = (text: string) => encoder.encode(text).byteLength;

const present = (text: string) => text.replaceAll("\u0000", "");

export const cleanText = (text: string) => present(text).slice(0, MAX_TEXT);

export const keptText = (kind: OfflineKind, text: string) =>
  kind === "chat" ? present(text).slice(-MAX_TEXT) : cleanText(text);

export const wasTruncated = (text: string) => present(text).length > MAX_TEXT;

export const cleanTitle = (title: string) => {
  const flat = present(title).replaceAll(/\s+/gu, " ").trim().slice(0, MAX_TITLE);

  return flat === "" ? "Untitled" : flat;
};

export const clampPosition = (position: number) =>
  Predicate.isNumber(position) && Number.isFinite(position)
    ? Math.min(1, Math.max(0, position))
    : 0;

export const isExpired = (item: SavedItem, now: number) =>
  item.pinned !== true && now - item.savedAt > EXPIRY_MS;

export const readingOrder = (items: ReadonlyArray<SavedItem>, now: number) =>
  items
    .filter((item) => !isExpired(item, now))
    .toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || b.savedAt - a.savedAt);

export const sizeOf = (item: SavedItem) => bytesOf(item.text) + bytesOf(item.title) + 96;

export const bounded = (items: ReadonlyArray<SavedItem>) => {
  const kept: Array<SavedItem> = [];
  let bytes = 0;

  for (const item of items) {
    if (kept.length >= MAX_ITEMS) {
      break;
    }

    const size = sizeOf(item);

    if (bytes + size > MAX_BYTES) {
      continue;
    }

    bytes += size;
    kept.push(item);
  }

  return kept;
};

export const expiresAt = (items: ReadonlyArray<SavedItem>, now: number) => {
  const due = items
    .flatMap((item) => (item.pinned === true ? [] : [item.savedAt + EXPIRY_MS]))
    .filter((at) => at > now);

  return due.length === 0 ? now + EXPIRY_MS : Math.min(...due);
};

export const chatTextOf = (
  lines: ReadonlyArray<{ readonly role: string; readonly text: string }>,
) =>
  lines
    .flatMap((line) =>
      (line.role === "user" || line.role === "assistant") && line.text.trim() !== ""
        ? [`${line.role === "user" ? "You" : "Raiden"}\n${line.text.trim()}`]
        : [],
    )
    .join("\n\n");

let database: Promise<IDBDatabase | undefined> | undefined;

const openDatabase = () => {
  database ??= new Promise<IDBDatabase | undefined>((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(undefined);

      return;
    }

    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;

        if (!db.objectStoreNames.contains(ITEMS)) {
          db.createObjectStore(ITEMS, { keyPath: "id" });
        }

        if (!db.objectStoreNames.contains(META)) {
          db.createObjectStore(META, { keyPath: "key" });
        }
      };

      request.onsuccess = () => {
        request.result.onversionchange = () => {
          request.result.close();
          database = undefined;
        };

        resolve(request.result);
      };

      request.onerror = () => resolve(undefined);

      request.onblocked = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });

  return database;
};

export const closeDatabase = async () => {
  const db = await database?.catch(() => undefined);

  db?.close();
  database = undefined;
};

const fallback = new Map<string, SavedItem>();

const fallbackMeta = new Map<string, SidebarCache>();

const write = async (
  store: string,
  mode: IDBTransactionMode,
  run: (each: IDBObjectStore) => IDBRequest,
) => {
  const db = await openDatabase();

  if (db === undefined) {
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const request = run(db.transaction(store, mode).objectStore(store));

      request.onsuccess = () => resolve();

      request.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
};

const read = async <A>(
  store: string,
  run: (each: IDBObjectStore) => IDBRequest,
  schema: Schema.ConstraintDecoder<A>,
) => {
  const db = await openDatabase();

  if (db === undefined) {
    return undefined;
  }

  const decode = Schema.decodeUnknownOption(schema);

  return new Promise<A | undefined>((resolve) => {
    try {
      const request = run(db.transaction(store, "readonly").objectStore(store));

      request.onsuccess = () => resolve(Option.getOrUndefined(decode(request.result)));

      request.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
};

const itemsOf = (rows: ReadonlyArray<typeof HeldItem.Type>) =>
  rows.map((row) => ({
    ...row,
    truncated: row.truncated === true,
    fresh: row.fresh ?? row.savedAt,
  }));

const readItems = async () => {
  const rows = await read(ITEMS, (each) => each.getAll(), Schema.Array(HeldItem));

  return rows === undefined ? [...fallback.values()] : itemsOf(rows);
};

const heldItemOf = Schema.decodeUnknownOption(HeldItem);

const keysOf = Schema.decodeUnknownOption(Schema.Array(Schema.String));

type Outcome = { readonly kind: "keep" } | { readonly kind: "write"; readonly item: SavedItem };

const keep: Outcome = { kind: "keep" };

const stored = (item: SavedItem) => ({ kind: "write", item }) satisfies Outcome;

const heldOf = (decoded: Option.Option<typeof HeldItem.Type>) =>
  Option.match(decoded, { onNone: () => undefined, onSome: (row) => itemsOf([row])[0] });

const mutate = async (id: string, change: (held: SavedItem | undefined) => Outcome) => {
  const db = await openDatabase();

  if (db === undefined) {
    const outcome = change(fallback.get(id));

    if (outcome.kind === "write") {
      fallback.set(id, outcome.item);
    }

    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(ITEMS, "readwrite");
      const store = tx.objectStore(ITEMS);
      const request = store.get(id);

      request.onsuccess = () => {
        const outcome = change(heldOf(heldItemOf(request.result)));

        if (outcome.kind === "write") {
          store.put(outcome.item);
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
};

const remove = async (id: string) => {
  fallback.delete(id);
  await write(ITEMS, "readwrite", (each) => each.delete(id));
};

const readSidebar = async () => {
  const held = await read(META, (each) => each.get(SIDEBAR_KEY), MetaRow);

  return held?.value ?? fallbackMeta.get(SIDEBAR_KEY);
};

const writeSidebar = async (cache: SidebarCache) => {
  fallbackMeta.set(SIDEBAR_KEY, cache);
  await write(META, "readwrite", (each) => each.put({ key: SIDEBAR_KEY, value: cache }));
};

const wipe = async () => {
  fallback.clear();
  fallbackMeta.clear();
  await write(ITEMS, "readwrite", (each) => each.clear());
  await write(META, "readwrite", (each) => each.clear());
};

const prefListeners = new Set<() => void>();

const itemListeners = new Set<() => void>();

const reachListeners = new Set<() => void>();

const readEnabled = () => {
  try {
    const saved = localStorage.getItem(OFFLINE_PREF);

    return saved === null ? true : saved === "on";
  } catch {
    return false;
  }
};

const readEpoch = () => {
  try {
    return Number(localStorage.getItem(EPOCH_KEY) ?? 0) || 0;
  } catch {
    return 0;
  }
};

const readClearedAt = () => {
  try {
    return Number(localStorage.getItem(CLEARED_KEY) ?? 0) || 0;
  } catch {
    return 0;
  }
};

const writeClearedAt = (at: number) => {
  try {
    localStorage.setItem(CLEARED_KEY, String(at));
  } catch {
    return;
  }
};

const writeEpoch = (value: number) => {
  try {
    localStorage.setItem(EPOCH_KEY, String(value));
  } catch {
    return;
  }
};

let enabled = readEnabled();

let epoch = readEpoch();

let clearedAt = readClearedAt();

export const offlineEnabled = () => enabled;

export const offlineEpoch = () => epoch;

export const offlineClearedAt = () => clearedAt;

const bumpEpoch = () => {
  epoch += 1;
  writeEpoch(epoch);
};

const noteCleared = () => {
  clearedAt = Date.now();
  writeClearedAt(clearedAt);
};

const emit = () => {
  for (const listener of itemListeners) {
    listener();
  }
};

const emitPref = () => {
  for (const listener of prefListeners) {
    listener();
  }
};

export const subscribeOffline = (listener: () => void) => {
  prefListeners.add(listener);

  return () => {
    prefListeners.delete(listener);
  };
};

export const subscribeSaved = (listener: () => void) => {
  itemListeners.add(listener);

  return () => {
    itemListeners.delete(listener);
  };
};

export const useOfflineEnabled = () =>
  useSyncExternalStore(
    subscribeOffline,
    () => enabled,
    () => false,
  );

const nativeBridge = () =>
  typeof window === "undefined" ? undefined : window.webkit?.messageHandlers?.["raidenOffline"];

const post = (message: BridgeMessage) => {
  const bridge = nativeBridge();

  if (bridge === undefined) {
    return;
  }

  try {
    bridge.postMessage(message);
  } catch {
    return;
  }
};

export const bridgePayload = (items: ReadonlyArray<SavedItem>, now: number) => {
  let kept = bounded(readingOrder(items, now));

  for (;;) {
    const message = {
      type: "snapshot",
      items: kept.map((item) => ({
        ...item,
        position: clampPosition(item.position),
      })),
      expiresAt: expiresAt(kept, now),
    } satisfies BridgeMessage;

    if (bytesOf(JSON.stringify(message)) <= BRIDGE_BYTES || kept.length === 0) {
      return message;
    }

    kept = kept.slice(0, -1);
  }
};

export const syncBridge = async () => {
  if (nativeBridge() === undefined) {
    return;
  }

  if (!enabled) {
    post({ type: "clear" });

    return;
  }

  post(bridgePayload(await readItems(), Date.now()));
};

let bridgeTimer: ReturnType<typeof setTimeout> | undefined;

const scheduleBridge = () => {
  clearTimeout(bridgeTimer);
  bridgeTimer = setTimeout(() => void syncBridge(), 1000);
};

const retain = async (kept: ReadonlyArray<SavedItem>) => {
  const ids = new Set(kept.map((item) => item.id));

  for (const item of fallback.values()) {
    if (!ids.has(item.id)) {
      fallback.delete(item.id);
    }
  }

  const db = await openDatabase();

  if (db === undefined) {
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(ITEMS, "readwrite");
      const store = tx.objectStore(ITEMS);
      const keys = store.getAllKeys();

      keys.onsuccess = () => {
        for (const key of Option.getOrElse(keysOf(keys.result), () => [])) {
          if (!ids.has(key)) {
            store.delete(key);
          }
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
};

export const pruneSaved = async (now = Date.now()) => {
  const items = await readItems();
  const kept = bounded(readingOrder(items, now));

  if (kept.length !== items.length) {
    await retain(kept);
    emit();
  }

  return kept;
};

export const saveSnapshot = async (input: {
  readonly id: string;
  readonly kind: typeof Kind.Type;
  readonly title: string;
  readonly text: string;
  readonly fresh?: number | undefined;
}) => {
  if (!enabled || !ID.test(input.id)) {
    return;
  }

  if (boundPrincipal === undefined) {
    if (deferred.length < 5) {
      deferred.push({ ...input, fresh: input.fresh ?? Date.now() });
    }

    return;
  }

  const text = keptText(input.kind, input.text);

  if (text.trim() === "") {
    return;
  }

  const started = epoch;
  const fresh = input.fresh ?? Date.now();

  await mutate(input.id, (held) => {
    if (
      started !== epoch ||
      !enabled ||
      boundPrincipal === undefined ||
      fresh <= clearedAt ||
      (held !== undefined && fresh < held.fresh)
    ) {
      return keep;
    }

    return stored({
      id: input.id,
      kind: input.kind,
      title: cleanTitle(input.title),
      text,
      truncated: wasTruncated(input.text),
      savedAt: Date.now(),
      fresh,
      pinned: held?.pinned === true,
      position: held?.position ?? 0,
    });
  });

  if (started !== epoch) {
    await remove(input.id);

    return;
  }

  await retain(bounded(readingOrder(await readItems(), Date.now())));
  await syncBridge();
  emit();
};

export const saveBoxSnapshot = async ({ id, title, text, capturedAt }: Snapshot) => {
  try {
    await saveSnapshot({ id, kind: "box", title, text, fresh: capturedAt });
  } catch {
    return;
  }
};

export const saveChatSnapshot = async ({
  id,
  title,
  text,
  fresh,
}: Snapshot & { readonly fresh?: number | undefined }) => {
  try {
    await saveSnapshot({ id, kind: "chat", title, text, fresh });
  } catch {
    return;
  }
};

export const setPinned = async (id: string, pinned: boolean) => {
  await mutate(id, (held) =>
    held === undefined || held.pinned === pinned ? keep : stored({ ...held, pinned }),
  );

  await syncBridge();
  emit();
};

export const togglePin = async (id: string) => {
  await mutate(id, (held) =>
    held === undefined ? keep : stored({ ...held, pinned: held.pinned !== true }),
  );

  await syncBridge();
  emit();
};

export const savePosition = async (id: string, position: number) => {
  if (!enabled) {
    return;
  }

  const next = clampPosition(position);

  await mutate(id, (held) =>
    held === undefined || Math.abs(held.position - next) < 0.01
      ? keep
      : stored({ ...held, position: next }),
  );

  scheduleBridge();
};

export const forgetSaved = async (id: string) => {
  await remove(id);
  await syncBridge();
  emit();
};

export const clearSaved = async () => {
  bumpEpoch();
  noteCleared();
  await wipe();
  post({ type: "clear" });
  emit();
};

export const setOfflineEnabled = (next: boolean) => {
  if (enabled === next) {
    return;
  }

  enabled = next;

  try {
    localStorage.setItem(OFFLINE_PREF, next ? "on" : "off");
  } catch {
    enabled = next;
  }

  if (next) {
    void pruneSaved();
  } else {
    void clearSaved();
  }

  emitPref();
};

export const savedItems = async (now = Date.now()) => readingOrder(await readItems(), now);

export const saveSidebarCache = async (cache: {
  readonly rows: ReadonlyArray<Row>;
  readonly boxes: ReadonlyArray<BoxRow>;
  readonly projects: ReadonlyArray<string>;
}) => {
  if (!enabled) {
    return;
  }

  await writeSidebar({
    rows: JSON.stringify(cache.rows.slice(0, SIDEBAR_ROWS)),
    boxes: JSON.stringify(cache.boxes.slice(0, SIDEBAR_BOXES)),
    projects: cache.projects.slice(0, SIDEBAR_BOXES),
    savedAt: Date.now(),
  });
};

export const readSidebarCache = async (now = Date.now()) => {
  if (!enabled) {
    return undefined;
  }

  const held = await readSidebar();

  return held === undefined || now - held.savedAt > EXPIRY_MS ? undefined : held;
};

export const bindPrincipal = async (server: string, principal: string | undefined) => {
  boundPrincipal = principal;

  if (principal === undefined) {
    return;
  }

  const held = Option.getOrUndefined(identityOf(readIdentityText() ?? ""));

  if (held !== undefined && (held.server !== server || held.principal !== principal)) {
    await clearSaved();
  }

  try {
    localStorage.setItem(IDENTITY_KEY, JSON.stringify({ server, principal }));
  } catch {
    return;
  }
};

export const savedOwner = () => Option.isSome(identityOf(readIdentityText() ?? ""));

let boundPrincipal: string | undefined;

const deferred: Array<Parameters<typeof saveSnapshot>[0]> = [];

const readIdentityText = () => {
  try {
    return localStorage.getItem(IDENTITY_KEY);
  } catch {
    return undefined;
  }
};

const ONLINE: Reach = { kind: "online", principal: undefined };

const deviceOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

let reach: Reach = deviceOffline() ? { kind: "offline" } : ONLINE;

export const currentReach = () => reach;

const setReach = (next: Reach) => {
  if (next.kind === reach.kind && (next.kind !== "denied" || reach.kind !== "denied")) {
    return;
  }

  reach = next;

  for (const listener of reachListeners) {
    listener();
  }
};

export const useReach = () =>
  useSyncExternalStore(
    (listener) => {
      reachListeners.add(listener);

      return () => {
        reachListeners.delete(listener);
      };
    },
    currentReach,
    () => ONLINE,
  );

export const mayReadSaved = (value: Reach) =>
  value.kind === "offline" || value.kind === "unreachable" || value.kind === "failing";

export const reachNotice = (value: Reach) =>
  Match.value(value).pipe(
    Match.when({ kind: "online" }, () => ""),
    Match.when({ kind: "offline" }, () => "This device is offline. Showing saved copies."),
    Match.when({ kind: "unreachable" }, () => "The server isn't answering. Showing saved copies."),
    Match.when(
      { kind: "failing" },
      ({ status }) => `The server answered ${status}. Showing saved copies.`,
    ),
    Match.when(
      { kind: "uncertain" },
      ({ status }) =>
        `Raiden answered ${status} without confirming your sign-in. Saved copies stay.`,
    ),
    Match.when({ kind: "denied" }, () => "Sign in to raiden through Cloudflare Access."),
    Match.exhaustive,
  );

const apply = async (next: Reach, origin: Origin) => {
  if (next.kind === "online") {
    await bindPrincipal(origin.base, next.principal);

    for (const held of deferred.splice(0)) {
      await saveSnapshot(held);
    }

    await pruneSaved();
  } else if (next.kind === "denied") {
    await clearSaved();
  }

  setReach(next.kind === "unreachable" && deviceOffline() ? { kind: "offline" } : next);
};

let lastTrouble = 0;

export const noteNetworkTrouble = (origin: Origin) => {
  const now = Date.now();

  if (now - lastTrouble < 3000) {
    return;
  }

  lastTrouble = now;
  void refreshReach(origin);
};

export const CONFIRM_MS = 1500;

const AWAY_POLL_MS = 5000;

const HOME_POLL_MS = 30_000;

let reached = false;

export const confirmedReach = async (probe: () => Promise<Reach>, live: boolean) => {
  const first = await probe();

  if (!live || first.kind === "online" || first.kind === "denied" || deviceOffline()) {
    return first;
  }

  await new Promise((resolve) => {
    setTimeout(resolve, CONFIRM_MS);
  });

  return probe();
};

let probing: Promise<Reach> | undefined;

export const refreshReach = async (origin: Origin) => {
  if (probing !== undefined) {
    return probing;
  }

  probing = (async () => {
    const next = await confirmedReach(() => reachOf(origin), reached);

    reached = next.kind === "online";
    await apply(next, origin);

    return next;
  })();

  try {
    return await probing;
  } finally {
    probing = undefined;
  }
};

const refuseAccess = async () => {
  setReach({ kind: "denied", status: 401 });
  await clearSaved();
};

const isSnapshotEvent = (event: Event): event is CustomEvent<Json> => "detail" in event;

const onBoxSnapshot = (event: Event) => {
  const snapshot = isSnapshotEvent(event) ? snapshotOf(event.detail) : Option.none();

  if (Option.isSome(snapshot)) {
    void saveBoxSnapshot(snapshot.value);
  }
};

const ShellMessage = Schema.Struct({ type: Schema.String });

const shellMessageOf = Schema.decodeUnknownOption(ShellMessage);

const followShell = (event: MessageEvent) => {
  const message = shellMessageOf(event.data);

  if (Option.exists(message, (each) => each.type === "raiden:offline-cleared")) {
    void closeDatabase().then(() => refuseAccess());
  }
};

const watchShell = () => {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return () => undefined;
  }

  navigator.serviceWorker.addEventListener("message", followShell);

  return () => navigator.serviceWorker.removeEventListener("message", followShell);
};

export const watchBoxSnapshots = () => {
  window.addEventListener("raiden:box-snapshot", onBoxSnapshot);

  return () => window.removeEventListener("raiden:box-snapshot", onBoxSnapshot);
};

const followStorage = (event: StorageEvent) => {
  if (event.key !== EPOCH_KEY && event.key !== OFFLINE_PREF && event.key !== CLEARED_KEY) {
    return;
  }

  epoch = Math.max(epoch, readEpoch());
  clearedAt = Math.max(clearedAt, readClearedAt());
  enabled = readEnabled();
  emitPref();
  emit();
};

const noteOffline = () => setReach({ kind: "offline" });

export const startOffline = (origin: Origin) => {
  const stopBoxes = watchBoxSnapshots();

  const stopShell = watchShell();

  const refresh = () => void refreshReach(origin);

  const visible = () => {
    if (document.visibilityState === "visible") {
      refresh();
    }
  };

  window.addEventListener("online", refresh);
  window.addEventListener("offline", noteOffline);
  window.addEventListener("storage", followStorage);
  document.addEventListener("visibilitychange", visible);

  let timer: ReturnType<typeof setTimeout> | undefined;

  const poll = () => {
    clearTimeout(timer);

    const away = reach.kind !== "online" && reach.kind !== "denied";

    timer = setTimeout(
      () => {
        visible();
        poll();
      },
      away ? AWAY_POLL_MS : HOME_POLL_MS,
    );
  };

  reachListeners.add(poll);
  poll();
  refresh();

  return () => {
    stopBoxes();
    stopShell();
    reachListeners.delete(poll);
    clearTimeout(timer);
    window.removeEventListener("online", refresh);
    window.removeEventListener("offline", noteOffline);
    window.removeEventListener("storage", followStorage);
    document.removeEventListener("visibilitychange", visible);
  };
};

export const forgetOnRefusal = refuseAccess;
