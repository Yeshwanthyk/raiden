import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CompactionTask, hook } from "@earendil-works/pi-durable";
import type { Conversation, EntryId, EntryRecord } from "@earendil-works/pi-durable";
import { Predicate, Schema } from "effect";
import {
  buildDeterministicCheckpoint,
  checkpointBudget,
  condenseItem,
  validateCheckpoint,
} from "./checkpoint.ts";
import { projectBatch, projectEntry } from "./project.ts";
import type { MemoryItem } from "./project.ts";
import type { MemoryStore } from "./store.ts";
import { createMemoryTools } from "./tools.ts";

export const MEMORY_PREAMBLE =
  "Use any compaction checkpoint and memory_recall hits as leads only—never guess or fabricate from a summary. For owner intent, constraints, approvals, and corrections, rely on the owner's verbatim words in this chat; if compacted out, search with memory_recall and open the exact passage with memory_zoom (checking surrounding entries for later corrections—the latest applicable owner correction governs). For current code and git state, read the actual files in /workspace (and for a child's work, inspect its report and subagent_diff/subagent_read, attributing child claims to the child). For historical commands and outcomes, open the original call and result with memory_zoom; never claim a check passes now without verifying the current revision. Separate requested, attempted, observed, verified, and still open; quote identifiers, paths, decisions, errors, and approvals only from an opened source, and if evidence is missing, conflicting, or truncated, state what you established and what remains unknown.";

export const INDEX_BATCH_LIMIT = 100;

const DEFAULT_CONTEXT_WINDOW = 200_000;

const DEFAULT_RESERVE_TOKENS = 16_384;

const DEFAULT_KEEP_RECENT_TOKENS = 20_000;

const EntryNumber = Schema.declare(
  (value: unknown): value is EntryId =>
    Predicate.isNumber(value) && Number.isSafeInteger(value) && value > 0,
);

const entryIdOf = Schema.decodeUnknownSync(EntryNumber);

export const indexMemoryStep = async (
  store: MemoryStore,
  conversation: Conversation,
  batchLimit = INDEX_BATCH_LIMIT,
) => {
  const current = store.state();

  const query =
    current.cursorEntryId > 0
      ? ({
          order: "ascending",
          minEntryId: entryIdOf(current.cursorEntryId + 1),
        } as const)
      : ({ order: "ascending" } as const);

  const page = await conversation.entries(query, batchLimit, undefined, BACKGROUND_CONTEXT);

  if (page.items.length === 0) {
    return { indexed: 0, hasMore: false };
  }

  const delta = projectBatch(
    page.items,
    current.scopeStartId,
    current.cursorEntryId,
    (id) => store.entryMeta(id)?.kind,
    (id) => store.entryMeta(id)?.scope_start_id,
    (id) => store.entryMeta(id)?.revision ?? 0,
  );

  store.applyDelta(delta);

  return {
    indexed: page.items.length,
    hasMore: page.next !== undefined,
  };
};

export type MemoryExtensionHost = {
  readonly store: MemoryStore;
  readonly conversation: () => Promise<Conversation>;
  readonly now?: () => number;
};

type Contribution = NonNullable<EntryRecord["model"]>;

const replacementIn = async (conversation: Conversation, sourceId: number, targetId: number) => {
  const page = await conversation.entries(
    {
      order: "ascending",
      minEntryId: entryIdOf(sourceId),
      maxEntryId: entryIdOf(sourceId),
    },
    1,
    undefined,
    BACKGROUND_CONTEXT,
  );

  const edit = page.items[0]?.edits?.find(
    (candidate) => Number(candidate.target) === targetId && candidate.action === "replace",
  );

  return edit?.action === "replace" ? edit.messages : undefined;
};

const readWindow = async (
  store: MemoryStore,
  conversation: Conversation,
  entryId: number,
  radius: number,
  scopeStartId: number,
) => {
  const minId = Math.max(1, entryId - radius);

  const maxId = entryId + radius;

  const [page, view] = await Promise.all([
    conversation.entries(
      {
        order: "ascending",
        minEntryId: entryIdOf(minId),
        maxEntryId: entryIdOf(maxId),
      },
      radius * 2 + 5,
      undefined,
      BACKGROUND_CONTEXT,
    ),
    conversation.context(BACKGROUND_CONTEXT),
  ]);

  const effective = new Map<number, Contribution>();

  view.entries.forEach((entry, index) => {
    effective.set(Number(entry.id), view.contributions[index] ?? []);
  });

  const omitted = new Set<number>();

  const entries: Array<EntryRecord> = [];

  for (const entry of page.items) {
    const id = Number(entry.id);

    const contribution = effective.get(id);

    if (contribution !== undefined) {
      if (contribution.length === 0 && projectEntry(entry, 0).length > 0) {
        omitted.add(id);

        continue;
      }

      entries.push({ ...entry, model: contribution });

      continue;
    }

    const edit = store.latestEditOf(id, scopeStartId);

    if (edit?.action === "omit") {
      omitted.add(id);

      continue;
    }

    if (edit?.action === "replace") {
      const messages = await replacementIn(conversation, edit.sourceId, id);

      entries.push(messages === undefined ? entry : { ...entry, model: messages });

      continue;
    }

    entries.push(entry);
  }

  return { entries, omitted };
};

const PAGE_ROWS = 400;

const condensedItems = (store: MemoryStore, scopeStartId: number, firstKeptId: number) => {
  const items: Array<MemoryItem> = [];

  let before = firstKeptId;

  for (;;) {
    const rows = store.itemsInRange(scopeStartId, before, PAGE_ROWS).slice(-PAGE_ROWS);

    const full = rows.length === PAGE_ROWS;
    const whole = full ? rows.filter((item) => item.entryId !== rows[0]?.entryId) : rows;

    const page = whole.length > 0 ? whole : rows;

    for (const item of page.toReversed()) {
      const condensed = condenseItem(item);

      if (condensed !== undefined) {
        items.push(condensed);
      }
    }

    const oldest = page[0];

    if (!full || oldest === undefined) {
      return items.toReversed();
    }

    before = oldest.entryId;
  }
};

export const runBeforeCompact = (
  store: MemoryStore,
  firstKeptId: number,
  now: () => number = Date.now,
  contextWindow = DEFAULT_CONTEXT_WINDOW,
) => {
  const current = store.state();

  if (current.cursorEntryId < firstKeptId - 1) {
    return undefined;
  }

  const scopeStartId = current.scopeStartId;

  const maxTokens = checkpointBudget({
    contextWindow,
    reserveTokens: DEFAULT_RESERVE_TOKENS,
    keepRecentTokens: DEFAULT_KEEP_RECENT_TOKENS,
  });

  const visibleIds = store.visibleIdsInRange(scopeStartId, firstKeptId);

  const latestCorrectionId = store.latestCorrectionEntryId(scopeStartId, firstKeptId);

  const cached = store.getCheckpoint(scopeStartId, firstKeptId);

  if (cached !== undefined) {
    const checked = validateCheckpoint({
      body: cached.body,
      scopeStartId,
      firstKeptId,
      visibleIds,
      maxTokens,
    });

    if (
      checked.ok &&
      (latestCorrectionId === undefined || checked.refs.includes(latestCorrectionId))
    ) {
      return { kind: "summary", summary: cached.body } as const;
    }
  }

  const items = condensedItems(store, scopeStartId, firstKeptId);

  const built = buildDeterministicCheckpoint({
    items,
    scopeStartId,
    firstKeptId,
    maxTokens,
  });

  if (built === undefined) {
    return undefined;
  }

  store.putCheckpoint(scopeStartId, firstKeptId, built.body, built.tokens, now());

  return { kind: "summary", summary: built.body } as const;
};

export const readMemoryEntries = async (
  host: MemoryExtensionHost,
  entryId: number,
  radius: number,
) => {
  const conversation = await host.conversation();

  await indexMemoryStep(host.store, conversation, INDEX_BATCH_LIMIT).catch(() => undefined);

  const scopeStartId = host.store.state().scopeStartId;

  const loaded = await readWindow(host.store, conversation, entryId, radius, scopeStartId);

  return { scopeStartId, entries: loaded.entries, omitted: loaded.omitted };
};

export const createMemoryExtension = (host: MemoryExtensionHost) => {
  const tools = createMemoryTools({
    recall: async (query) => {
      const conversation = await host.conversation();

      await indexMemoryStep(host.store, conversation, INDEX_BATCH_LIMIT).catch(() => undefined);

      return host.store.recall(query);
    },
    readEntries: (entryId, radius) => readMemoryEntries(host, entryId, radius),
  });

  const compactHook = hook(CompactionTask, {
    beforeCompact: async (compaction, api, context) => {
      const { model } = await api.agent(context);

      const window =
        model === undefined
          ? undefined
          : api.models.getModel(model.provider, model.modelId)?.contextWindow;

      return runBeforeCompact(host.store, Number(compaction.firstKept), host.now, window);
    },
  });

  return {
    tools,
    hooks: [compactHook],
  };
};
