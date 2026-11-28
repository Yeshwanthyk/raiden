import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import type { EntryId, EntryRecord } from "@earendil-works/pi-durable";
import { Predicate, Schema } from "effect";
import {
  buildDeterministicCheckpoint,
  validateCheckpoint,
} from "../src/session/memory/checkpoint.ts";
import type { Action, Initial, State, Step } from "../src/session/memory/memory.types.ts";
import { projectBatch } from "../src/session/memory/project.ts";
import type { MemoryItem } from "../src/session/memory/project.ts";

const EntryNumber = Schema.declare(
  (value: unknown): value is EntryId =>
    Predicate.isNumber(value) && Number.isSafeInteger(value) && value > 0,
);

const idOf = Schema.decodeUnknownSync(EntryNumber);

const emit = (line: Initial | Step) => {
  process.stdout.write(`${JSON.stringify(line)}\n`);
};

const stateOf = (
  phase: State["phase"],
  entries: number,
  cursor: number,
  edited: boolean,
  resetDone: boolean,
  ckpt: State["ckpt"],
  servedBad: boolean,
) =>
  ({
    phase,
    entries,
    cursor,
    edited,
    resetDone,
    ckpt,
    servedBad,
    cacheBusted: false,
    blocked: false,
  }) satisfies State;

const step = (action: Action, state: State) => ({ action, state }) satisfies Step;

const run = () => {
  let phase: State["phase"] = "idle";

  const entriesCount = 1;

  let cursor = 0;

  let edited = false;

  const resetDone = false;

  let ckpt: State["ckpt"] = "none";

  let servedBad = false;

  const itemsByEntry = new Map<number, ReadonlyArray<MemoryItem>>();

  let cachedBody: string | undefined;

  const snapshot = () => stateOf(phase, entriesCount, cursor, edited, resetDone, ckpt, servedBad);

  emit({ state: snapshot() });

  const e1: EntryRecord = {
    id: idOf(1),
    conversationId: ROOT_CONVERSATION_ID,
    kind: "pi.user",
    model: [{ role: "user", content: "keep cache intact", timestamp: 100 }],
  };

  phase = "indexing";
  emit(step("IndexStart", snapshot()));

  const delta1 = projectBatch(
    [e1],
    0,
    0,
    () => undefined,
    () => undefined,
    () => 0,
  );

  itemsByEntry.set(1, delta1.upsert);
  cursor = 1;

  const built = buildDeterministicCheckpoint({
    items: [...itemsByEntry.values()].flat(),
    scopeStartId: 0,
    firstKeptId: 2,
    maxTokens: 500,
  });

  if (built !== undefined) {
    cachedBody = built.body;
    ckpt = "valid";
  }

  phase = "idle";
  emit(step("IndexDone", snapshot()));

  const editEntry: EntryRecord = {
    id: idOf(2),
    conversationId: ROOT_CONVERSATION_ID,
    kind: "pi.user",
    model: [{ role: "user", content: "omit 1", timestamp: 200 }],
    edits: [{ target: idOf(1), action: "omit" }],
  };

  const delta2 = projectBatch(
    [editEntry],
    0,
    1,
    () => "pi.user",
    () => 0,
    () => 0,
  );

  for (const omitted of delta2.omittedEntryIds) {
    itemsByEntry.delete(omitted);
  }

  edited = true;

  if (delta2.invalidateFromEntryId !== null) {
    cachedBody = undefined;
    ckpt = "none";
  }

  emit(step("ApplyEdit", snapshot()));

  phase = "compacting";
  emit(step("CompactStart", snapshot()));

  if (cachedBody !== undefined) {
    const visibleIds = new Set(itemsByEntry.keys());

    const checked = validateCheckpoint({
      body: cachedBody,
      scopeStartId: 0,
      firstKeptId: 2,
      visibleIds,
      maxTokens: 500,
    });

    if (!checked.ok) {
      servedBad = true;
    }
  }

  phase = "ready";
  emit(step("CompactFinish", snapshot()));

  itemsByEntry.clear();
  cursor = 0;
  ckpt = "none";
  phase = "forked";
  emit(step("ForkSession", snapshot()));
};

run();
