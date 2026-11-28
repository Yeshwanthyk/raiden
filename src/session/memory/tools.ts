import type { EntryRecord, ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { MemoryOrigin, projectEntry } from "./project.ts";
import type { MemoryItem } from "./project.ts";
import type { RecallQuery } from "./store.ts";

const RecallArgs = Schema.Struct({
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  origin: Schema.optional(MemoryOrigin),
  limit: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 25 })),
  ),
});

const ZoomArgs = Schema.Struct({
  entryId: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  offset: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
  maxBytes: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 512, maximum: 32_768 })),
  ),
  context: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 2 })),
  ),
});

const decodeRecall = Schema.decodeUnknownOption(RecallArgs);

const decodeZoom = Schema.decodeUnknownOption(ZoomArgs);

const encoder = new TextEncoder();

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

const DEFAULT_ZOOM_BYTES = 16_384;

const textOutput = (said: string) => [{ type: "text" as const, text: said }];

const refused = (detail: string) => ({ output: textOutput(detail), isError: true });

const formatTs = (ts: number) => (ts > 0 ? new Date(ts).toISOString() : "unknown-time");

const NONE_OFFSET: number | null = null;

const sliceUtf8 = (text: string, offset: number, maxBytes: number) => {
  const bytes = encoder.encode(text);

  if (offset >= bytes.length) {
    return { chunk: "", totalBytes: bytes.length, nextOffset: NONE_OFFSET };
  }

  const end = Math.min(bytes.length, offset + maxBytes);

  const chunk = decoder.decode(bytes.subarray(offset, end));

  return {
    chunk,
    totalBytes: bytes.length,
    nextOffset: end < bytes.length ? end : null,
  };
};

export type RecallHit = {
  readonly entryId: number;
  readonly part: number;
  readonly origin: MemoryOrigin;
  readonly kind: MemoryItem["kind"];
  readonly toolName: string | null;
  readonly ts: number;
  readonly truncated: boolean;
  readonly snippet: string;
};

export type MemoryToolHost = {
  readonly recall: (query: RecallQuery) => Promise<ReadonlyArray<RecallHit>>;
  readonly readEntries: (
    entryId: number,
    radius: number,
  ) => Promise<{
    readonly scopeStartId: number;
    readonly entries: ReadonlyArray<EntryRecord>;
    readonly omitted: ReadonlySet<number>;
  }>;
};

const formatItemHeader = (item: MemoryItem) => {
  const tool = item.toolName === null ? "" : `/${item.toolName}`;

  const trunc = item.truncated ? " [original-truncated]" : "";

  const files = item.attachments.length === 0 ? "" : ` [files: ${item.attachments.join(", ")}]`;

  return `[#${item.entryId}.${item.part}] (${item.origin}/${item.kind}${tool} @ ${formatTs(item.ts)})${trunc}${files}`;
};

export const runMemoryRecall = async (
  host: MemoryToolHost,
  args: Parameters<typeof decodeRecall>[0],
) => {
  const parsed = decodeRecall(args);

  if (Option.isNone(parsed)) {
    return refused(
      "Provide a non-empty query string (1-200 chars), optional origin, and optional limit (1-25).",
    );
  }

  const { query, origin, limit } = parsed.value;

  const hits = await host.recall(
    origin === undefined
      ? limit === undefined
        ? { query }
        : { query, limit }
      : limit === undefined
        ? { query, origin }
        : { query, origin, limit },
  );

  if (hits.length === 0) {
    return {
      output: textOutput(
        `No memory matches for "${query}". Try a shorter identifier or check workspace files.`,
      ),
      isError: false,
    };
  }

  const lines = hits.map((hit) => {
    const tool = hit.toolName === null ? "" : `/${hit.toolName}`;

    const trunc = hit.truncated ? " [truncated]" : "";

    return `[#${hit.entryId}] (${hit.origin}/${hit.kind}${tool} @ ${formatTs(hit.ts)})${trunc} ${hit.snippet}`;
  });

  return {
    output: textOutput(
      `${lines.join("\n")}\n\nCall memory_zoom(entryId) to read the verbatim passage before quoting or acting.`,
    ),
    isError: false,
  };
};

export const runMemoryZoom = async (
  host: MemoryToolHost,
  args: Parameters<typeof decodeZoom>[0],
) => {
  const parsed = decodeZoom(args);

  if (Option.isNone(parsed)) {
    return refused(
      "Provide entryId (>= 1), optional offset (>= 0), maxBytes (512-32768), and context (0-2).",
    );
  }

  const { entryId, offset = 0, maxBytes = DEFAULT_ZOOM_BYTES, context = 0 } = parsed.value;

  const loaded = await host.readEntries(entryId, context);

  if (entryId < loaded.scopeStartId || loaded.omitted.has(entryId)) {
    return refused(`Entry #${entryId} is outside the active session scope or was omitted.`);
  }

  const target = loaded.entries.find((entry) => entry.id === entryId);

  if (target === undefined) {
    return refused(`Entry #${entryId} not found in this session.`);
  }

  const items = projectEntry(target, loaded.scopeStartId);

  if (items.length === 0) {
    return refused(
      `Entry #${entryId} has no visible content (system, compaction, aborted, or memory tool).`,
    );
  }

  const body = items.map((item) => `${formatItemHeader(item)}\n${item.text}`).join("\n\n");

  const paged = sliceUtf8(body, offset, maxBytes);

  const footer =
    paged.nextOffset === null
      ? `[bytes ${offset}..${paged.totalBytes} of ${paged.totalBytes}]`
      : `[bytes ${offset}..${paged.nextOffset} of ${paged.totalBytes}; pass offset=${paged.nextOffset} for more]`;

  const neighbors =
    context === 0
      ? []
      : loaded.entries
          .filter(
            (entry) =>
              entry.id !== entryId &&
              entry.id >= loaded.scopeStartId &&
              !loaded.omitted.has(entry.id),
          )
          .flatMap((entry) =>
            projectEntry(entry, loaded.scopeStartId).map(
              (item) => `${formatItemHeader(item)} ${item.text.slice(0, 200)}`,
            ),
          );

  const suffix = neighbors.length === 0 ? "" : `\n\nSurrounding entries:\n${neighbors.join("\n")}`;

  return {
    output: textOutput(`${paged.chunk}\n\n${footer}${suffix}`),
    isError: false,
  };
};

export const createMemoryTools = (host: MemoryToolHost) => {
  const recallTool: ToolRegistration = {
    name: "memory_recall",
    description:
      "Search this session's committed history (including compacted turns) by keyword or phrase. Returns matching entry IDs, speakers/origins, timestamps, and snippets. Treat snippets as leads only; call memory_zoom on an entryId to read the verbatim passage before quoting or acting.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "Keywords, identifier, path, error string, or phrase to search for.",
        },
        origin: {
          type: "string",
          enum: ["owner", "parent", "child", "box", "ship", "assistant", "tool"],
          description: "Optional speaker/origin filter.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 25,
          description: "Maximum hits to return (default 10).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => runMemoryRecall(host, args),
  };

  const zoomTool: ToolRegistration = {
    name: "memory_zoom",
    description:
      "Open a specific session entry verbatim from durable history by entryId (with optional byte offset pagination and surrounding context entries). Use this to verify exact owner instructions, corrections, errors, and tool outputs.",
    parameters: {
      type: "object",
      properties: {
        entryId: {
          type: "integer",
          minimum: 1,
          description: "The entryId from a checkpoint citation [#id] or memory_recall hit.",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "UTF-8 byte offset for paging long entries (default 0).",
        },
        maxBytes: {
          type: "integer",
          minimum: 512,
          maximum: 32_768,
          description: "Maximum UTF-8 bytes to return (default 16384).",
        },
        context: {
          type: "integer",
          minimum: 0,
          maximum: 2,
          description: "Number of surrounding entries before and after to preview (default 0).",
        },
      },
      required: ["entryId"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => runMemoryZoom(host, args),
  };

  return [recallTool, zoomTool] as const;
};
