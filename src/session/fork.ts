import type { Workspace } from "@cloudflare/computer";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
  ContextEdit,
  Conversation,
  ConversationId,
  Cursor,
  EntryDraft,
  EntryId,
  EntryRecord,
  Tx,
} from "@earendil-works/pi-durable";
import { ROOT } from "./root.ts";

const PAGE = 500;

const SKIPPED = new Set(["node_modules"]);

const PERMISSIONS = 0o777;

type Dirent = {
  readonly name: string;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly isSymbolicLink: boolean;
};

export type Source = {
  readonly readdir: (path: string) => Promise<ReadonlyArray<Dirent>>;
  readonly lstat: (path: string) => Promise<{ readonly mode: number }>;
  readonly readlink: (path: string) => Promise<string>;
  readonly readFile: (
    path: string,
    options: { readonly byteOffset?: number },
  ) => Promise<string | ReadableStream<Uint8Array>>;
};

type Target = Pick<Workspace["fs"], "mkdir" | "rm" | "symlink" | "writeFile">;

export const copyTree = async (source: Source, target: Target) => {
  await target.rm(ROOT, { recursive: true, force: true });
  await target.mkdir(ROOT, { recursive: true });

  const pending = [ROOT];

  let copied = 0;

  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    for (const entry of await source.readdir(dir)) {
      const path = `${dir}/${entry.name}`;

      if (entry.isSymbolicLink) {
        await target.symlink(await source.readlink(path), path);
        copied += 1;
      } else if (entry.isDirectory && !SKIPPED.has(entry.name)) {
        await target.mkdir(path, { recursive: true });
        pending.push(path);
      } else if (entry.isFile) {
        const { mode } = await source.lstat(path);

        await target.writeFile(path, await source.readFile(path, { byteOffset: 0 }), {
          mode: mode & PERMISSIONS,
        });
        copied += 1;
      }
    }
  }

  return copied;
};

export const readEntries = async (conversation: Conversation, at?: number) => {
  const entries: Array<EntryRecord> = [];

  let cursor: Cursor | undefined;

  do {
    const page = await conversation.entries(
      { order: "ascending" },
      PAGE,
      cursor,
      BACKGROUND_CONTEXT,
    );

    entries.push(...page.items.filter((entry) => at === undefined || entry.id <= at));
    cursor = page.next;
  } while (cursor !== undefined);

  return entries;
};

const headOf = (entry: EntryRecord, ids: ReadonlyMap<EntryId, EntryId>) => {
  if (entry.head === undefined) {
    return {};
  }

  if (entry.head === entry.id) {
    return { head: "self" } satisfies Pick<EntryDraft, "head">;
  }

  const head = ids.get(entry.head);

  return head === undefined ? {} : ({ head } satisfies Pick<EntryDraft, "head">);
};

const editsOf = (entry: EntryRecord, ids: ReadonlyMap<EntryId, EntryId>) => {
  if (entry.edits === undefined) {
    return {};
  }

  const edits = entry.edits.flatMap((edit) => {
    const target = ids.get(edit.target);

    return target === undefined ? [] : [{ ...edit, target } satisfies ContextEdit];
  });

  return { edits };
};

export const draftOf = (entry: EntryRecord, ids: ReadonlyMap<EntryId, EntryId>) => {
  const {
    id: _id,
    conversationId: _conversationId,
    byTaskId: _byTaskId,
    head: _head,
    edits: _edits,
    ...content
  } = entry;

  return { ...content, ...headOf(entry, ids), ...editsOf(entry, ids) } satisfies EntryDraft;
};

export const importEntries = async (
  tx: Tx,
  conversationId: ConversationId,
  entries: ReadonlyArray<EntryRecord>,
) => {
  if ((await tx.latestEntryId(conversationId)) !== undefined) {
    return 0;
  }

  const ids = new Map<EntryId, EntryId>();

  for (const entry of entries) {
    const made = await tx.appendEntry(conversationId, draftOf(entry, ids));

    ids.set(entry.id, made.id);
  }

  return entries.length;
};
