import type { JsonValue } from "@earendil-works/chord/json";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { FILE, MAX_FILES } from "../files/media.ts";
import type { Row } from "../protocol/home.ts";
import { firstLine } from "../protocol/list.ts";
import { nounOf } from "./subagents.ts";
import { REPORT, SEND, SPAWN } from "./words.ts";

const LONG_CHARS = 16_000;

const SHORT_CHARS = 2000;

const WHAT_CHARS = 200;

const FAILURE_CHARS = 500;

const MAX_PROOF = 8;

const MAX_BATCH = 8;

const said = (chars: number) =>
  Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(chars));

const Proof = Schema.Struct({
  what: said(WHAT_CHARS),
  result: Schema.Literals(["passed", "failed", "not_run"]),
  detail: Schema.optional(Schema.String.check(Schema.isMaxLength(SHORT_CHARS))),
  file: Schema.optional(Schema.String.check(Schema.isPattern(FILE))),
});

type Proof = typeof Proof.Type;

const DiffStat = Schema.Struct({ files: Schema.Number, rev: Schema.String });

const diff = Schema.optional(DiffStat);

const Done = Schema.Struct({
  status: Schema.Literal("done"),
  summary: said(LONG_CHARS),
  proof: Schema.Array(Proof).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_PROOF)),
  diff,
});

const Blocked = Schema.Struct({
  status: Schema.Literal("blocked"),
  summary: said(LONG_CHARS),
  needs: Schema.Literals(["parent", "owner"]),
  question: said(SHORT_CHARS),
  diff,
});

const Failed = Schema.Struct({
  status: Schema.Literal("failed"),
  summary: said(LONG_CHARS),
  reason: said(SHORT_CHARS),
  proof: Schema.optional(Schema.Array(Proof).check(Schema.isMaxLength(MAX_PROOF))),
  diff,
});

const Ended = Schema.Struct({ status: Schema.Literal("ended"), text: Schema.String });

const Stopped = Schema.Struct({ status: Schema.Literal("stopped"), text: Schema.String });

const Stated = Schema.Union([Done, Blocked, Failed]).pipe(Schema.toTaggedUnion("status"));

const Report = Schema.Union([Done, Blocked, Failed, Ended, Stopped]).pipe(
  Schema.toTaggedUnion("status"),
);

export type Stated = typeof Stated.Type;

export type Report = typeof Report.Type;

const statedOf = Schema.decodeUnknownOption(Stated);

const proofOf = Report.match({
  done: ({ proof }) => proof,
  failed: ({ proof = [] }) => proof,
  blocked: () => [],
  ended: () => [],
  stopped: () => [],
});

export const filesIn = (reports: ReadonlyArray<Report>) => [
  ...new Set(reports.flatMap(proofOf).flatMap(({ file }) => (file === undefined ? [] : [file]))),
];

export type Input =
  | { readonly id: number; readonly status: "queued" | "placed" }
  | { readonly id: number; readonly status: "done"; readonly answer: number }
  | {
      readonly id: number;
      readonly status: "unanswered";
      readonly entry?: number | undefined;
      readonly reason: string;
      readonly detail?: JsonValue | undefined;
    };

type RunFailure = { readonly taskId: number; readonly inputs: ReadonlyArray<number> };

export type Closing = {
  readonly once: string;
  readonly aborted: boolean;
  readonly report: Report;
};

const oneLine = (text: string) =>
  text
    .replaceAll(/<[^>]*>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, FAILURE_CHARS);

const detailOf = Schema.decodeUnknownOption(Schema.String);

const stopped = (text: string) => ({ status: "stopped", text }) satisfies Report;

const ended = (text: string) =>
  ({ status: "ended", text: text.slice(0, LONG_CHARS) }) satisfies Report;

export const unread = (operationId: string) =>
  ({
    once: operationId,
    aborted: false,
    report: ended("raiden could not read how this turn ended."),
  }) satisfies Closing;

export const closing = (
  operationId: string,
  record: Input,
  failure: RunFailure | undefined,
  answer: string,
) => {
  if (record.status === "done") {
    return {
      once: `answer-${record.answer}`,
      aborted: false,
      report: ended(answer),
    } satisfies Closing;
  }

  if (record.status !== "unanswered") {
    return unread(operationId);
  }

  const detail = Option.getOrElse(detailOf(record.detail), () => "");

  const aborted = record.reason === "aborted" && detail === "";

  if (record.entry === undefined && aborted) {
    return {
      once: operationId,
      aborted,
      report: stopped("It had not read your message."),
    } satisfies Closing;
  }

  return {
    once:
      failure !== undefined && failure.inputs.includes(record.id)
        ? `run-${failure.taskId}`
        : operationId,
    aborted,
    report: aborted
      ? stopped("")
      : ended(`It failed: ${oneLine(detail === "" ? record.reason : detail)}`),
  } satisfies Closing;
};

const PARENTS = [SPAWN, SEND, REPORT];

export const owesReport = (operationId: string) =>
  PARENTS.some((prefix) => operationId.startsWith(prefix));

const TAGS = /<(?=\/?raiden-)/giu;

const HEADINGS = /^\[(?=Report from )/gmu;

const spokenByChild = (text: string) => text.trim().replaceAll(TAGS, "<​").replaceAll(HEADINGS, "[​");

const RESULTS = { passed: "passed", failed: "failed", not_run: "not run" } as const;

const proofLines = (proof: ReadonlyArray<Proof>, kept: ReadonlySet<string>) =>
  proof.length === 0
    ? []
    : [
        "Proof:",
        ...proof.map(({ what, result, detail = "", file }) =>
          [
            `- ${RESULTS[result]}: ${spokenByChild(what)}`,
            ...(detail.trim() === "" ? [] : [` — ${spokenByChild(detail)}`]),
            ...(file === undefined || kept.has(file) ? [] : [` (file ${file} is gone)`]),
          ].join(""),
        ),
      ];

const diffLines = (stat: typeof diff.Type) =>
  stat === undefined
    ? []
    : [`Diff: ${stat.files} ${stat.files === 1 ? "file" : "files"}, rev ${stat.rev}`];

const NEEDS = { parent: "blocked, needs you", owner: "blocked, needs the owner" } as const;

const textLines = (text: string) => (text.trim() === "" ? [] : [spokenByChild(text)]);

const shown = (report: Report, kept: ReadonlySet<string>) =>
  Report.match(report, {
    done: (done) => ({
      state: "done",
      lines: [
        spokenByChild(done.summary),
        ...proofLines(done.proof, kept),
        ...diffLines(done.diff),
      ],
    }),
    blocked: (blocked) => ({
      state: NEEDS[blocked.needs],
      lines: [
        spokenByChild(blocked.summary),
        `Question: ${spokenByChild(blocked.question)}`,
        ...diffLines(blocked.diff),
      ],
    }),
    failed: (failed) => ({
      state: "failed",
      lines: [
        spokenByChild(failed.summary),
        `Reason: ${spokenByChild(failed.reason)}`,
        ...proofLines(failed.proof ?? [], kept),
        ...diffLines(failed.diff),
      ],
    }),
    ended: ({ text }) => ({
      state: "ended without a report",
      lines: [...textLines(text), "Read its transcript before relying on this."],
    }),
    stopped: ({ text }) => ({ state: "stopped by the owner", lines: textLines(text) }),
  });

export const reported = (report: Report) => {
  const { state, lines } = shown(report, new Set(filesIn([report])));

  return [state, ...lines].join("\n");
};

const quoted = (label: string) => firstLine(label).replaceAll(/["[\]]/gu, "'");

export const rendered = (child: Row, reports: ReadonlyArray<Report>, kept: ReadonlySet<string>) =>
  reports
    .map((report) => {
      const { state, lines } = shown(report, kept);

      return [
        `[Report from ${nounOf(child)} "${quoted(child.title ?? child.prompt)}" · ${child.id} · ${state}]`,
        ...lines,
      ].join("\n");
    })
    .join("\n\n");

const rowOf = Schema.decodeUnknownOption(
  Schema.Struct({ seq: Schema.Number, data: Schema.fromJsonString(Report) }),
);

const STOPPED = "stopped";

export const openReports = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS reports (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, data TEXT NOT NULL, batch INTEGER, acked INTEGER NOT NULL DEFAULT 0)",
  );
  sql.exec("CREATE TABLE IF NOT EXISTS answers (op TEXT PRIMARY KEY, report TEXT NOT NULL)");

  const rows = (where: string, ...values: ReadonlyArray<number>) =>
    sql
      .exec(`SELECT seq, data FROM reports WHERE ${where}`, ...values)
      .toArray()
      .flatMap((raw) => Option.toArray(rowOf(raw)));

  const file = (id: string, report: Report) => {
    sql.exec("INSERT OR IGNORE INTO reports (id, data) VALUES (?, ?)", id, JSON.stringify(report));
  };

  return {
    owed: () => rows("acked = 0 LIMIT 1").length > 0,
    last: () => rows("1 ORDER BY seq DESC LIMIT 1").map(({ data }) => reported(data))[0],
    state: (id: string, report: Stated, operations: ReadonlyArray<string>) => {
      file(id, report);

      for (const operation of operations) {
        sql.exec("INSERT OR REPLACE INTO answers (op, report) VALUES (?, ?)", operation, id);
      }
    },
    stop: (operations: ReadonlyArray<string>) => {
      for (const operation of operations) {
        sql.exec("INSERT OR IGNORE INTO answers (op, report) VALUES (?, ?)", operation, STOPPED);
      }
    },
    close: (child: string, operation: string, { once, aborted, report }: Closing) => {
      const [answer] = sql
        .exec("SELECT report FROM answers WHERE op = ?", operation)
        .toArray()
        .map((row) => String(row.report));

      if (answer === undefined || (answer === STOPPED && !aborted)) {
        file(`${child}:end:${once}`, report);
      }
    },
    batch: () => {
      const [open] = rows("acked = 0 AND batch IS NOT NULL ORDER BY seq LIMIT 1");

      const [first, ...rest] = rows("acked = 0 AND batch IS NULL ORDER BY seq LIMIT ?", MAX_BATCH);

      if (open === undefined && first !== undefined) {
        const within = rest.findIndex(
          (_, index) =>
            filesIn([first, ...rest.slice(0, index + 1)].map(({ data }) => data)).length >
            MAX_FILES,
        );

        const last =
          (within === -1 ? rest.at(-1) : within === 0 ? first : rest[within - 1]) ?? first;

        sql.exec(
          "UPDATE reports SET batch = ? WHERE acked = 0 AND batch IS NULL AND seq <= ?",
          first.seq,
          last.seq,
        );
      }

      const frozen = rows("acked = 0 AND batch IS NOT NULL ORDER BY seq");

      const [head] = frozen;

      return head === undefined
        ? undefined
        : { id: head.seq, reports: frozen.map(({ data }) => data) };
    },
    ack: (batch: number) => {
      sql.exec("UPDATE reports SET acked = 1 WHERE batch = ?", batch);
    },
  };
};

const refused = (detail: string) => ({
  output: [{ type: "text" as const, text: detail }],
  isError: true,
});

export type ReportHost = {
  readonly missing: (files: ReadonlyArray<string>) => Promise<ReadonlyArray<string>>;
  readonly file: (
    callId: string,
    report: Stated,
  ) => Promise<{ readonly detail: string } | undefined>;
};

const NEEDED =
  "Give a summary with status done and proof, with status blocked, needs and question, or with status failed and reason.";

export const runReport = async (
  host: ReportHost,
  args: Parameters<typeof statedOf>[0],
  callId: string,
) => {
  const decoded = statedOf(args);

  if (Option.isNone(decoded)) {
    return refused(NEEDED);
  }

  const files = filesIn([decoded.value]);

  if (files.length > MAX_FILES) {
    return refused(`A report takes at most ${MAX_FILES} files.`);
  }

  const [missing] = await host.missing(files);

  if (missing !== undefined) {
    return refused(`File ${missing} isn't in this chat.`);
  }

  const rejected = await host.file(callId, decoded.value);

  if (rejected !== undefined) {
    return refused(rejected.detail);
  }

  return {
    output: [{ type: "text" as const, text: "Reported." }],
    isError: false,
    control: { terminate: true },
  };
};

export const createReportTool = (host: ReportHost) => {
  const tool: ToolRegistration = {
    name: "report",
    description:
      "End this piece of work and send the result to the session that started you. done: finished, with proof. blocked: you need an answer; give one question. failed: it cannot be done; say why. Your diff and transcript can be read, so do not paste them.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["done", "blocked", "failed"] },
        summary: {
          type: "string",
          maxLength: LONG_CHARS,
          description: "Your complete answer, or what you changed.",
        },
        proof: {
          type: "array",
          maxItems: MAX_PROOF,
          description: "The checks you ran. done needs at least one.",
          items: {
            type: "object",
            properties: {
              what: { type: "string", maxLength: WHAT_CHARS, description: "The check." },
              result: { type: "string", enum: ["passed", "failed", "not_run"] },
              detail: { type: "string", maxLength: SHORT_CHARS },
              file: {
                type: "string",
                description: "Id of a file in this session that shows it, such as a screenshot.",
              },
            },
            required: ["what", "result"],
            additionalProperties: false,
          },
        },
        needs: {
          type: "string",
          enum: ["parent", "owner"],
          description: "With blocked: who can answer.",
        },
        question: { type: "string", maxLength: SHORT_CHARS, description: "With blocked." },
        reason: { type: "string", maxLength: SHORT_CHARS, description: "With failed." },
      },
      required: ["status", "summary"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args, api) => runReport(host, args, api.callId),
  };

  return tool;
};
