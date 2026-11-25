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

const PAGE = 500;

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
