import { useSyncExternalStore } from "react";

type Draft = {
  readonly text: string;
  readonly attempt?: { readonly text: string; readonly key: string };
  readonly sending?: boolean;
  readonly error?: string;
};

const empty: Draft = { text: "" };
const drafts = new Map<string, Draft>();
let working: ReadonlyArray<string> = [];
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

const write = (id: string, draft: Draft) => {
  const existed = drafts.has(id);

  if (!draft.text && !draft.sending) {
    drafts.delete(id);
  } else {
    drafts.set(id, draft);
  }

  if (id.startsWith("row:") && existed !== drafts.has(id)) {
    working = [...drafts.keys()].flatMap((key) => (key.startsWith("row:") ? [key.slice(4)] : []));
  }

  for (const listener of listeners) {
    listener();
  }
};

const workingIds = () => working;

export const useWorkingDrafts = () => useSyncExternalStore(subscribe, workingIds, workingIds);

export const useDeskDraft = (id: string) => {
  const read = () => drafts.get(id) ?? empty;
  const draft = useSyncExternalStore(subscribe, read, read);

  const edit = (text: string) => {
    if (!read().sending) {
      write(id, { ...read(), text });
    }
  };

  const begin = (text: string, fallback = text) => {
    const current = read();

    if (current.sending) {
      return;
    }

    const attempt =
      current.attempt?.text === text ? current.attempt : { text, key: crypto.randomUUID() };

    write(id, { text: current.text || fallback, sending: true, attempt });

    return attempt.key;
  };

  const finish = (key: string, error?: string) => {
    const current = read();

    if (current.attempt?.key !== key) {
      return;
    }

    write(id, error === undefined ? empty : { ...current, sending: false, error });
  };

  return { ...draft, edit, begin, finish };
};
