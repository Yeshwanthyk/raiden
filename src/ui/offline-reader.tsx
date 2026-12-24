import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icon.tsx";
import { SidebarButton } from "./layout.tsx";
import type { OfflineKind, Reach, SavedItem } from "./offline.ts";
import {
  mayReadSaved,
  EXPIRY_MS,
  reachNotice,
  savePosition,
  savedItems,
  subscribeSaved,
  togglePin,
  useOfflineEnabled,
  useReach,
} from "./offline.ts";

const savedLabel = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export const savedAgo = (at: number, now: number) => {
  const days = Math.floor((now - at) / 86_400_000);

  if (days <= 0) {
    return "today";
  }

  return days === 1 ? "yesterday" : `${days} days ago`;
};

export const expiryLabel = () => {
  const days = Math.max(0, Math.round(EXPIRY_MS / 86_400_000));

  return `Unpinned copies expire after ${days} days; pinned copies stay until you clear them.`;
};

export const useSavedItem = (id: string) => {
  const [state, setState] = useState<{
    readonly id: string;
    readonly item: SavedItem | undefined;
  }>();

  useEffect(() => {
    let live = true;

    const load = async () => {
      const items = await savedItems();

      if (live) {
        setState({ id, item: items.find((item) => item.id === id) });
      }
    };

    void load();

    const unsubscribe = subscribeSaved(() => void load());

    return () => {
      live = false;
      unsubscribe();
    };
  }, [id]);

  return {
    ready: state?.id === id,
    item: state?.id === id ? state.item : undefined,
  };
};

export const useSavedItems = () => {
  const [items, setItems] = useState<ReadonlyArray<SavedItem>>([]);

  useEffect(() => {
    let live = true;

    const load = async () => {
      const next = await savedItems();

      if (live) {
        setItems(next);
      }
    };

    void load();

    const unsubscribe = subscribeSaved(() => void load());

    return () => {
      live = false;
      unsubscribe();
    };
  }, []);

  return items;
};

const OfflineNotice = ({ reach }: { reach: Reach }) =>
  reach.kind === "online" ? null : (
    <div className="notice offline-notice" data-tone="warning" role="status">
      <Icon name="globe" size={14} />
      <span>{reachNotice(reach)}</span>
    </div>
  );

const Locked = ({ reach }: { reach: Reach }) => (
  <div className="offline-empty">
    <Icon name="alert" size={18} />
    <h2>Couldn’t confirm your sign-in</h2>
    <p>{reachNotice(reach)}</p>
    <p className="quiet">Nothing was removed. Raiden checks again when the connection returns.</p>
  </div>
);

const SignedOut = () => (
  <div className="offline-empty">
    <Icon name="alert" size={18} />
    <h2>Signed out</h2>
    <p>
      Raiden refused this device, so its saved copies were removed. Sign in through Cloudflare
      Access, then reload.
    </p>
    <button className="button pressable" type="button" onClick={() => window.location.reload()}>
      Reload
    </button>
  </div>
);

const Unavailable = ({
  kind,
  id,
  enabled,
}: {
  kind: OfflineKind;
  id: string;
  enabled: boolean;
}) => (
  <div className="offline-empty">
    <Icon name={kind === "box" ? "box" : "chat"} size={18} />
    <h2>{enabled ? "Not saved on this device" : "Offline reading is off"}</h2>
    <p>
      {enabled
        ? kind === "box"
          ? "This Box has no saved text here. Open it once while connected and its text is kept for reading offline."
          : "This chat has no saved copy here. Open it once while connected and its messages are kept for reading offline."
        : "This device isn’t keeping saved copies. Turn on “Save for offline reading” in Settings to keep recent chats and Box text."}
    </p>
    <p className="quiet">
      Saved copy <code>{id}</code>
    </p>
    <div className="offline-actions">
      <Link className="button pressable" to="/settings">
        Open settings
      </Link>
      <Link className="button pressable" to="/">
        Home
      </Link>
    </div>
  </div>
);

const Pin = ({ item }: { item: SavedItem }) => (
  <button
    type="button"
    className="button pressable offline-pin"
    aria-pressed={item.pinned}
    aria-label={item.pinned ? "Unpin this copy" : "Pin this copy"}
    title={item.pinned ? "Pinned copies stay until you clear them" : "Pin this copy"}
    onClick={() => void togglePin(item.id)}
  >
    <Icon name="pin" size={14} />
    {item.pinned ? "Pinned" : "Pin"}
  </button>
);

const Reading = ({ kind, id }: { kind: OfflineKind; id: string }) => {
  const { ready, item } = useSavedItem(id);
  const enabled = useOfflineEnabled();
  const reach = useReach();
  const host = useRef<HTMLElement>(null);
  const restored = useRef<string>(undefined);
  const last = useRef(0);

  useLayoutEffect(() => {
    const element = host.current;

    if (item === undefined || element === null || restored.current === item.id) {
      return;
    }

    restored.current = item.id;
    element.scrollTop = item.position * Math.max(0, element.scrollHeight - element.clientHeight);
  }, [item]);

  const onScroll = useCallback(() => {
    const element = host.current;

    if (item === undefined || element === null) {
      return;
    }

    const now = Date.now();

    if (now - last.current < 1500) {
      return;
    }

    last.current = now;

    const range = element.scrollHeight - element.clientHeight;

    void savePosition(item.id, range <= 0 ? 0 : element.scrollTop / range);
  }, [item]);

  const title = item?.title ?? (kind === "box" ? "Box" : "Chat");

  return (
    <div className="page offline-page">
      <header className="header">
        <SidebarButton />
        <div className="header-title">
          <h1 title={title}>{title}</h1>
        </div>
        {item === undefined ? null : <Pin item={item} />}
      </header>
      <main className="offline" data-scroll ref={host} onScroll={onScroll}>
        <div className="offline-inner">
          <OfflineNotice reach={reach} />
          {mayReadSaved(reach) ? (
            !ready ? (
              <p className="quiet">Loading the saved copy…</p>
            ) : item === undefined ? (
              <Unavailable kind={kind} id={id} enabled={enabled} />
            ) : (
              <>
                <p className="offline-meta">
                  <span>
                    {kind === "box" ? "Box text" : "Chat"} saved {savedLabel(item.savedAt)}
                  </span>
                  <span className="offline-dot" aria-hidden="true">
                    ·
                  </span>
                  <span>
                    {item.pinned ? "Pinned" : "Expires"} ·{" "}
                    {Math.round((item.text.length / 1000) * 10) / 10}k characters
                    {item.truncated ? " · truncated" : ""}
                  </span>
                </p>
                <div className="offline-text" role="document" aria-label="Saved copy">
                  {item.text}
                </div>
                <p className="quiet offline-foot">
                  {kind === "box"
                    ? "This is the last text the Box saved. Its app, calls and live output need a connection."
                    : "Read-only. Sending a message needs a connection, and nothing here is replayed."}{" "}
                  {item.pinned ? null : expiryLabel()}
                </p>
              </>
            )
          ) : reach.kind === "uncertain" ? (
            <Locked reach={reach} />
          ) : (
            <SignedOut />
          )}
        </div>
      </main>
    </div>
  );
};

export const OfflineChat = ({ session }: { session: string }) => (
  <Reading kind="chat" id={session} />
);

export const OfflineBox = ({ boxId }: { boxId: string }) => <Reading kind="box" id={boxId} />;

export const OfflineHome = () => {
  const reach = useReach();
  const enabled = useOfflineEnabled();
  const items = useSavedItems();

  return (
    <div className="page offline-page">
      <header className="header">
        <SidebarButton />
        <div className="header-title">
          <h1>Saved reading</h1>
        </div>
        <Link className="button pressable" to="/settings">
          Settings
        </Link>
      </header>
      <main className="offline" data-scroll>
        <div className="offline-inner">
          <OfflineNotice reach={reach} />
          {reach.kind === "uncertain" ? <Locked reach={reach} /> : null}
          {reach.kind === "denied" ? <SignedOut /> : null}
          {!enabled ? (
            <div className="offline-empty">
              <Icon name="globe" size={18} />
              <h2>Offline reading is off</h2>
              <p>
                This device isn’t keeping saved copies. Turn on “Save for offline reading” in
                Settings to keep recent chats and Box text.
              </p>
              <Link className="button pressable" to="/settings">
                Open settings
              </Link>
            </div>
          ) : items.length === 0 ? (
            <div className="offline-empty">
              <Icon name="globe" size={18} />
              <h2>Nothing saved yet</h2>
              <p>
                Chats you open and Box text you read are kept on this device for offline reading.
                This one has none yet.
              </p>
            </div>
          ) : (
            <ul className="offline-list" aria-label="Saved reading">
              {items.map((item) => (
                <li key={item.id} data-kind={item.kind} data-pinned={item.pinned}>
                  <Link
                    to={item.kind === "box" ? "/b/$boxId" : "/s/$sessionId"}
                    params={item.kind === "box" ? { boxId: item.id } : { sessionId: item.id }}
                    className="offline-row pressable"
                  >
                    <Icon name={item.kind === "box" ? "box" : "chat"} size={15} />
                    <span className="offline-row-title">{item.title}</span>
                    <span className="offline-row-meta">
                      {item.pinned ? <Icon name="pin" size={12} label="Pinned" /> : null}
                      {savedLabel(item.savedAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="quiet offline-foot">{expiryLabel()}</p>
        </div>
      </main>
    </div>
  );
};
