import { displayName } from "../protocol/list.ts";
import type { Row } from "../protocol/home.ts";

const TIER = { captain: "Captain", session: "Thread", subagent: "Subagent" } as const;

export const shareText = (row: Row, origin: string) =>
  [
    `raiden ${TIER[row.kind ?? "session"]} "${displayName(row)}"${row.repo === null ? "" : ` on ${row.repo}`}`,
    `${origin}/s/${row.id}`,
    "",
    "Read it:",
    `  raiden read ${row.id} --last 40`,
    ...(row.repo === null ? [] : [`  raiden diff ${row.id}`]),
    "Talk to it:",
    `  raiden send ${row.id} "<message>" --watch`,
  ].join("\n");
