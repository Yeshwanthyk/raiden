import { Option, Predicate, Schema } from "effect";
import type { ContextEdit, EntryRecord } from "@earendil-works/pi-durable";
import { AUTOMATION_FOLLOW } from "../words.ts";
import { readFiles } from "../../files/media.ts";
import {
  BOX_EVENTS,
  CHILD_REPORT,
  OWNER_TAG,
  PARENT_TAG,
  SHIP_TAG,
} from "../../protocol/conversation.ts";

export const MemoryOrigin = Schema.Literals([
  "owner",
  "parent",
  "child",
  "box",
  "ship",
  "assistant",
  "tool",
]);

export type MemoryOrigin = typeof MemoryOrigin.Type;

export const MemoryKind = Schema.Literals([
  "user",
  "assistant",
  "tool_call",
  "tool_result",
  "report",
  "box_event",
]);

export type MemoryKind = typeof MemoryKind.Type;

export type MemoryItem = {
  readonly entryId: number;
  readonly part: number;
  readonly scopeStartId: number;
  readonly origin: MemoryOrigin;
  readonly kind: MemoryKind;
  readonly toolName: string | null;
  readonly callId: string | null;
  readonly ts: number;
  readonly text: string;
  readonly truncated: boolean;
  readonly attachments: ReadonlyArray<string>;
  readonly revision: number;
};

export const MEMORY_TOOLS: ReadonlySet<string> = new Set([
  "memory_recall",
  "memory_zoom",
  "optmem",
]);

const EXCLUDED_STOP_REASONS: ReadonlySet<string> = new Set(["aborted", "error", "deferred"]);

const EXCLUDED_ENTRY_KINDS: ReadonlySet<string> = new Set([
  "pi.system",
  "pi.compaction",
  AUTOMATION_FOLLOW,
]);

const PARENT = new RegExp(`^${PARENT_TAG.replace(/\n$/u, "")}\\n?`, "u");

const SHIP = new RegExp(`^${SHIP_TAG.replace(/\n$/u, "")}\\n?`, "u");

const TRUNCATION_HINT = /\[\d+ more bytes\]|more characters truncated/u;

const EMPTY_ITEMS: ReadonlyArray<MemoryItem> = [];

const EMPTY_STRINGS: ReadonlyArray<string> = [];

const Part = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  mimeType: Schema.optional(Schema.String),
});

const Content = Schema.Union([Schema.String, Schema.Array(Part)]);

const Details = Schema.Struct({
  reason: Schema.optional(Schema.String),
  truncated: Schema.optional(Schema.Boolean),
  diffTruncated: Schema.optional(Schema.Boolean),
  exit: Schema.optional(Schema.Number),
});

const ModelMessage = Schema.Struct({
  role: Schema.String,
  content: Content,
  timestamp: Schema.optional(Schema.Number),
  stopReason: Schema.optional(Schema.String),
  toolCallId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  isError: Schema.optional(Schema.Boolean),
  details: Schema.optional(Details),
});

const decodeMessages = Schema.decodeUnknownOption(Schema.Array(ModelMessage));

type DecodedMessage = typeof ModelMessage.Type;

const textAndMediaOf = (content: typeof Content.Type) => {
  if (Predicate.isString(content)) {
    return { text: content, media: EMPTY_STRINGS };
  }

  const texts: Array<string> = [];

  const media: Array<string> = [];

  for (const part of content) {
    if (part.type === "text" && part.text !== undefined) {
      texts.push(part.text);
    } else if (part.type === "image") {
      media.push(part.mimeType === undefined ? "image" : `image:${part.mimeType}`);
    }
  }

  return { text: texts.join("\n"), media };
};

const classifyUser = (entryKind: string, raw: string) => {
  const { tiles, text } = readFiles(raw.trim());

  const files = tiles.map((tile) => tile.name);

  if (entryKind === CHILD_REPORT) {
    return { origin: "child" as const, kind: "report" as const, text, files };
  }

  if (entryKind === BOX_EVENTS) {
    return { origin: "box" as const, kind: "box_event" as const, text, files };
  }

  if (PARENT.test(text)) {
    return {
      origin: "parent" as const,
      kind: "user" as const,
      text: text.replace(PARENT, "").replace(OWNER_TAG, ""),
      files,
    };
  }

  if (SHIP.test(text)) {
    return {
      origin: "ship" as const,
      kind: "user" as const,
      text: text.replace(SHIP, ""),
      files,
    };
  }

  return { origin: "owner" as const, kind: "user" as const, text, files };
};

const formatToolCall = (name: string, args: typeof Part.Type.arguments) => {
  if (args === undefined) {
    return `${name}()`;
  }

  const encoded = Object.entries(args)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(", ");

  return `${name}(${encoded})`;
};

const projectMessages = (
  entryId: number,
  entryKind: string,
  messages: ReadonlyArray<DecodedMessage>,
  scopeStartId: number,
  revision: number,
) => {
  const items: Array<MemoryItem> = [];

  let part = 0;

  for (const message of messages) {
    const ts = message.timestamp ?? 0;

    if (message.role === "user") {
      const { text: raw, media } = textAndMediaOf(message.content);

      const classified = classifyUser(entryKind, raw);

      const attachments = [...classified.files, ...media];

      if (classified.text !== "" || attachments.length > 0) {
        items.push({
          entryId,
          part,
          scopeStartId,
          origin: classified.origin,
          kind: classified.kind,
          toolName: null,
          callId: null,
          ts,
          text: classified.text,
          truncated: TRUNCATION_HINT.test(classified.text),
          attachments,
          revision,
        });
        part += 1;
      }

      continue;
    }

    if (message.role === "assistant") {
      if (message.stopReason !== undefined && EXCLUDED_STOP_REASONS.has(message.stopReason)) {
        continue;
      }

      const { text: raw, media } = textAndMediaOf(message.content);

      const { tiles, text } = readFiles(raw.trim());

      const attachments = [...tiles.map((tile) => tile.name), ...media];

      if (text !== "" || attachments.length > 0) {
        items.push({
          entryId,
          part,
          scopeStartId,
          origin: "assistant",
          kind: "assistant",
          toolName: null,
          callId: null,
          ts,
          text,
          truncated: TRUNCATION_HINT.test(text),
          attachments,
          revision,
        });
        part += 1;
      }

      if (!Predicate.isString(message.content)) {
        for (const block of message.content) {
          if (block.type !== "toolCall" || block.name === undefined) {
            continue;
          }

          if (MEMORY_TOOLS.has(block.name)) {
            continue;
          }

          items.push({
            entryId,
            part,
            scopeStartId,
            origin: "assistant",
            kind: "tool_call",
            toolName: block.name,
            callId: block.id ?? null,
            ts,
            text: formatToolCall(block.name, block.arguments),
            truncated: false,
            attachments: [],
            revision,
          });
          part += 1;
        }
      }

      continue;
    }

    if (message.role === "toolResult") {
      const toolName = message.toolName ?? null;

      if (toolName !== null && MEMORY_TOOLS.has(toolName)) {
        continue;
      }

      const { text: raw, media } = textAndMediaOf(message.content);

      const { tiles, text: cleaned } = readFiles(raw.trim());

      const attachments = [...tiles.map((tile) => tile.name), ...media];

      const missing = message.details?.reason === "missing_result";

      const failed = message.isError === true && !missing;

      const prefix = missing ? "[missing tool result] " : failed ? "[tool error] " : "";

      const body = `${prefix}${cleaned}`.trim();

      const truncated =
        message.details?.truncated === true ||
        message.details?.diffTruncated === true ||
        TRUNCATION_HINT.test(cleaned);

      if (body !== "" || attachments.length > 0) {
        items.push({
          entryId,
          part,
          scopeStartId,
          origin: "tool",
          kind: "tool_result",
          toolName,
          callId: message.toolCallId ?? null,
          ts,
          text: body,
          truncated,
          attachments,
          revision,
        });
        part += 1;
      }
    }
  }

  return items;
};

export const projectEntry = (
  entry: EntryRecord,
  scopeStartId: number,
  edit?: ContextEdit,
  revision = 0,
) => {
  if (EXCLUDED_ENTRY_KINDS.has(entry.kind)) {
    return EMPTY_ITEMS;
  }

  if (edit?.action === "omit") {
    return EMPTY_ITEMS;
  }

  const raw = edit?.action === "replace" ? edit.messages : (entry.model ?? []);

  const decoded = decodeMessages(raw);

  if (Option.isNone(decoded)) {
    return EMPTY_ITEMS;
  }

  return projectMessages(entry.id, entry.kind, decoded.value, scopeStartId, revision);
};

export type ProjectedEdit = {
  readonly targetId: number;
  readonly sourceEntryId: number;
  readonly scopeStartId: number;
  readonly action: "omit" | "replace";
};

export type ProjectedDelta = {
  readonly scopeStartId: number;
  readonly cursorEntryId: number;
  readonly upsert: ReadonlyArray<MemoryItem>;
  readonly omittedEntryIds: ReadonlyArray<number>;
  readonly replacedEntries: ReadonlyArray<{
    readonly targetId: number;
    readonly items: ReadonlyArray<MemoryItem>;
  }>;
  readonly edits: ReadonlyArray<ProjectedEdit>;
  readonly invalidateFromEntryId: number | null;
};

export const projectBatch = (
  entries: ReadonlyArray<EntryRecord>,
  initialScopeStartId: number,
  initialCursorEntryId: number,
  knownKind: (entryId: number) => string | undefined,
  knownScope: (entryId: number) => number | undefined,
  knownRevision: (entryId: number) => number,
) => {
  let scopeStartId = initialScopeStartId;

  let cursorEntryId = initialCursorEntryId;

  const upsert: Array<MemoryItem> = [];

  const omittedEntryIds: Array<number> = [];

  const replacedEntries: Array<{
    readonly targetId: number;
    readonly items: ReadonlyArray<MemoryItem>;
  }> = [];

  const edits: Array<ProjectedEdit> = [];

  let invalidateFromEntryId: number | null = null;

  const batchKinds = new Map<number, string>();

  const batchScopes = new Map<number, number>();

  for (const entry of entries) {
    if (entry.id > cursorEntryId) {
      cursorEntryId = entry.id;
    }

    if (entry.kind === "pi.reset") {
      scopeStartId = entry.id;
    }

    batchKinds.set(entry.id, entry.kind);
    batchScopes.set(entry.id, scopeStartId);

    for (const edit of entry.edits ?? []) {
      const targetId = edit.target;

      invalidateFromEntryId =
        invalidateFromEntryId === null ? targetId : Math.min(invalidateFromEntryId, targetId);

      const targetScope = batchScopes.get(targetId) ?? knownScope(targetId) ?? scopeStartId;

      edits.push({
        targetId: Number(targetId),
        sourceEntryId: Number(entry.id),
        scopeStartId: targetScope,
        action: edit.action,
      });

      if (edit.action === "omit") {
        omittedEntryIds.push(targetId);
      } else {
        const targetKind = batchKinds.get(targetId) ?? knownKind(targetId) ?? "pi.user";

        const nextRevision = knownRevision(targetId) + 1;

        const decoded = decodeMessages(edit.messages);

        const items = Option.isSome(decoded)
          ? projectMessages(targetId, targetKind, decoded.value, targetScope, nextRevision)
          : [];

        replacedEntries.push({ targetId, items });
      }
    }

    const projected = projectEntry(entry, scopeStartId);

    for (const item of projected) {
      upsert.push(item);
    }
  }

  return {
    scopeStartId,
    cursorEntryId,
    upsert,
    omittedEntryIds,
    replacedEntries,
    edits,
    invalidateFromEntryId,
  } satisfies ProjectedDelta;
};
