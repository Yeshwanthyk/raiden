import { Facts } from "./evidence.ts";
import type { JsonValue } from "@earendil-works/chord/json";
import { terminal } from "./terminal.ts";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { FILE, MAX_FILES } from "../files/media.ts";
import type { Line } from "../protocol/conversation.ts";
import type { Row } from "../protocol/home.ts";
import { headingOf, withoutHeadings } from "../protocol/report.ts";
import { nounOf } from "./subagents.ts";
import { REPORT, SEND, SPAWN } from "./words.ts";
import { fail, say } from "./result.ts";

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

const handoff = {
  decision: Schema.optionalKey(said(SHORT_CHARS)),
  next: Schema.optionalKey(said(SHORT_CHARS)),
};

const Done = Schema.Struct({
  ...handoff,
  status: Schema.Literal("done"),
  summary: said(LONG_CHARS),
  proof: Schema.Array(Proof).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_PROOF)),
});

const Blocked = Schema.Struct({
  ...handoff,
  status: Schema.Literal("blocked"),
  summary: said(LONG_CHARS),
  needs: Schema.Literals(["parent", "owner"]),
  question: said(SHORT_CHARS),
  browser: Schema.optionalKey(Schema.Literal(true)),
});

const Failed = Schema.Struct({
  ...handoff,
  status: Schema.Literal("failed"),
  summary: said(LONG_CHARS),
  reason: said(SHORT_CHARS),
  proof: Schema.optional(Schema.Array(Proof).check(Schema.isMaxLength(MAX_PROOF))),
});

const Stated = Schema.Union([Done, Blocked, Failed]);

const diff = Schema.optional(Schema.Struct({ files: Schema.Number, rev: Schema.String }));

const facts = Schema.optionalKey(Facts);

const Ended = Schema.Struct({ facts, status: Schema.Literal("ended"), text: Schema.String });

const Stopped = Schema.Struct({ facts, status: Schema.Literal("stopped"), text: Schema.String });

const Report = Schema.Union([
  Schema.Struct({ ...Done.fields, facts, diff }),
  Schema.Struct({ ...Blocked.fields, facts, diff, review: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ ...Failed.fields, facts, diff }),
  Ended,
  Stopped,
]).pipe(Schema.toTaggedUnion("status"));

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

export const untagged = (text: string) => text.replaceAll(TAGS, "<\u200B");

const spokenByChild = (text: string) =>
  withoutHeadings(untagged(text.trim())).replaceAll(/^([ \t]*)Host check:/gimu, "$1Child claim:");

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

const NEEDS = {
  parent: "blocked, needs you",
  owner: "blocked, asked the owner on their Desk; their answer goes straight to this child",
} as const;

const textLines = (text: string) => (text.trim() === "" ? [] : [spokenByChild(text)]);

const claimed = (report: Report, kept: ReadonlySet<string>) =>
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
      state: blocked.review === undefined ? NEEDS[blocked.needs] : "blocked, awaiting your review",
      lines: [
        spokenByChild(blocked.summary),
        `Question: ${spokenByChild(blocked.question)}`,
        ...(blocked.review === undefined
          ? []
          : [
              `Use subagent_decide with call ${blocked.review} to answer or escalate this question.`,
            ]),
        ...diffLines(blocked.diff),
      ],
    }),
    failed: (failed) => ({
      state: "failed",
      lines: [
        spokenByChild(failed.summary),
        ...(failed.facts === undefined ? [`Reason: ${spokenByChild(failed.reason)}`] : []),
        ...proofLines(failed.proof ?? [], kept),
        ...diffLines(failed.diff),
      ],
    }),
    ended: ({ text }) => ({
      state: "ended without a report",
      lines: [...textLines(text), "Read its transcript before relying on this."],
    }),
    stopped: ({ text }) => ({
      state: "stopped by the owner or the Captain",
      lines: textLines(text),
    }),
  });

const field = (text: string) => spokenByChild(text).replaceAll(/\s+/gu, " ");

export const evidenceLine = (facts: Facts) => {
  const { receipt, revision, state, required } = facts;
  const command = receipt?.command ?? required;
  const check = command === undefined ? "" : ` · ${command}`;

  const checked =
    receipt === undefined
      ? ""
      : ` · ${field(receipt.backend)} exit ${receipt.exit} on ${receipt.input.slice(0, 12)} · call ${field(receipt.call)}`;

  return `Host check: ${state}${check}${checked}${revision === undefined ? "" : ` · saved ${revision.slice(0, 12)}`}`;
};

const unproven = ({ state, receipt }: Facts) => {
  if (receipt === undefined || (state !== "failed" && state !== "stale")) {
    return undefined;
  }

  const why =
    state === "failed"
      ? ""
      : receipt.input !== receipt.output
        ? ", but it changed files while it ran, so its result is stale"
        : receipt.manifest !== receipt.landed
          ? ", but the files it ran on differ from the saved ones, so its result is stale"
          : ", but files changed after it ran, so its result is stale";

  return `Not reported as done: ${receipt.command} exited ${receipt.exit}${why}. Fix what is wrong and rerun ${receipt.command} alone at the repository root, then report again. If it cannot pass, report again and say plainly why.`;
};

const shown = (report: Report, kept: ReadonlySet<string>, abridged = false) => {
  const body = claimed(report, kept);

  const claim = {
    state: body.state,
    lines: [
      ...body.lines,
      ...("decision" in report ? [`Child decision: ${field(report.decision)}`] : []),
      ...("next" in report ? [`Child next step: ${field(report.next)}`] : []),
    ],
  };

  const info = report.facts;

  if (info === undefined) {
    return claim;
  }

  const next =
    report.status === "done" && (info.state === "passed" || info.state === "not_required")
      ? "Review this result against the brief."
      : report.status === "blocked"
        ? "Resolve the question before continuing."
        : "Inspect the latest work and resolve missing or stale checks with the same child.";

  return {
    state: claim.state,
    lines: [
      ...claim.lines,
      "",
      `Assignment ${field(info.operation)}: ${field(info.objective)}`,
      ...(info.scope === undefined ? [] : [`Scope: ${field(info.scope)}`]),
      ...(info.success === undefined ? [] : [`Success: ${field(info.success)}`]),
      ...(info.paths.length === 0
        ? []
        : [`Changed paths (first 12): ${info.paths.map(field).join(", ")}`]),
      next,
      abridged ? evidenceLine(info).replace(" · ", "\nCheck details: ") : evidenceLine(info),
      ...(report.status === "failed" ? [`Failure reason: ${field(report.reason)}`] : []),
    ],
  };
};

export const reported = (report: Report) => {
  const { state, lines } = shown(report, new Set(filesIn([report])));

  return [state, ...lines].join("\n");
};

const digestReport = (report: Report, seq: number | undefined) => {
  if (
    seq === undefined ||
    report.status === "ended" ||
    report.status === "stopped" ||
    report.status === "blocked"
  ) {
    return { report, more: [] };
  }

  let shortened = false;

  const brief = (text: string, chars: number) => {
    if (text.length <= chars) {
      return text;
    }

    shortened = true;
    const tail = Math.floor(chars / 2);

    return `${text.slice(0, chars - tail)} […] ${text.slice(-tail)}`;
  };

  const proof = (items: ReadonlyArray<Proof>) =>
    items.map((item) =>
      item.detail === undefined ? item : { ...item, detail: brief(item.detail, 240) },
    );

  const facts = report.facts;

  const core = {
    summary: brief(report.summary, 800),
    ...(facts === undefined
      ? undefined
      : { facts: { ...facts, objective: brief(facts.objective, 300) } }),
  };

  const digest = Report.match(report, {
    done: (value) => ({ ...value, ...core, proof: proof(value.proof) }),
    failed: (value) => ({ ...value, ...core, proof: proof(value.proof ?? []) }),
    blocked: (value) => ({ ...value, ...core }),
    ended: (value) => value,
    stopped: (value) => value,
  });

  return {
    report: digest,
    more: shortened
      ? [
          `Excerpts marked […]. Optional subagent_read with this id and report ${seq} for the full text.`,
        ]
      : [],
  };
};

export const rendered = (
  child: Row,
  reports: ReadonlyArray<Report>,
  kept: ReadonlySet<string>,
  sequences?: ReadonlyArray<number>,
) =>
  reports
    .map((report, index) => {
      const digest = digestReport(report, sequences?.[index]);
      const { state, lines } = shown(digest.report, kept, digest.more.length > 0);

      return [
        headingOf({
          tier: nounOf(child),
          label: child.title ?? child.prompt,
          child: child.id,
          state,
        }),
        ...digest.more,
        ...lines,
      ].join("\n");
    })
    .join("\n\n");

const STANDING_CHARS = 2000;

const SINCE_CHARS = 800;

const clip = (text: string, chars: number) =>
  text.length > chars ? `${text.slice(0, chars - 1)}…` : text;

export const standing = (
  last: { readonly at: number; readonly report: Report } | undefined,
  lines: ReadonlyArray<Pick<Line, "id" | "role" | "text">>,
) => {
  const newest = (role: Line["role"]) =>
    lines.findLast((line) => line.role === role && line.id > (last?.at ?? 0));

  const answer = newest("assistant");

  if (last === undefined) {
    return clip(answer?.text ?? "", STANDING_CHARS);
  }

  if (answer === undefined && newest("user") === undefined) {
    return clip(reported(last.report), STANDING_CHARS);
  }

  const since =
    answer === undefined
      ? "It has a newer message and has not answered it yet."
      : `Since its last report: ${clip(answer.text, SINCE_CHARS)}`;

  return clip(`${since}\n\nLast report: ${reported(last.report)}`, STANDING_CHARS);
};

const rowOf = Schema.decodeUnknownOption(
  Schema.Struct({ seq: Schema.Number, at: Schema.Number, data: Schema.String }),
);

const reportIn = Schema.decodeUnknownOption(Schema.fromJsonString(Report));

const UNREADABLE = ended("It filed a report this build cannot read.");

const STOPPED = "stopped";

export const openReports = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS reports (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, data TEXT NOT NULL, at INTEGER NOT NULL DEFAULT 0, batch INTEGER, acked INTEGER NOT NULL DEFAULT 0)",
  );
  sql.exec("CREATE TABLE IF NOT EXISTS answers (op TEXT PRIMARY KEY, report TEXT NOT NULL)");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS refusals (op TEXT PRIMARY KEY, report TEXT NOT NULL, detail TEXT NOT NULL)",
  );

  const rows = (where: string, ...values: ReadonlyArray<number>) =>
    sql
      .exec(`SELECT seq, at, data FROM reports WHERE ${where}`, ...values)
      .toArray()
      .flatMap((raw) => Option.toArray(rowOf(raw)))
      .map(({ seq, at, data }) => {
        const report: Report = Option.getOrElse(reportIn(data), () => UNREADABLE);

        return { seq, at, report };
      });

  const file = (id: string, report: Report, at: number) => {
    sql.exec(
      "INSERT OR IGNORE INTO reports (id, data, at) VALUES (?, ?, ?)",
      id,
      JSON.stringify(report),
      at,
    );
  };

  return {
    owed: () => Number(sql.exec("SELECT count(*) AS n FROM reports WHERE acked = 0").one().n) > 0,
    find: (seq: number) => rows("seq = ?", seq)[0]?.report,
    last: () => rows("1 ORDER BY seq DESC LIMIT 1")[0],
    refuse: (id: string, facts: Facts) => {
      const [refused] = sql
        .exec("SELECT report, detail FROM refusals WHERE op = ?", facts.operation)
        .toArray();

      if (refused !== undefined) {
        return refused.report === id ? String(refused.detail) : undefined;
      }

      const detail = unproven(facts);

      if (
        detail === undefined ||
        sql.exec("SELECT 1 FROM reports WHERE id = ?", id).toArray().length > 0
      ) {
        return undefined;
      }

      sql.exec(
        "INSERT INTO refusals (op, report, detail) VALUES (?, ?, ?)",
        facts.operation,
        id,
        detail,
      );

      return detail;
    },
    state: (
      id: string,
      report: Exclude<Report, { status: "ended" | "stopped" }>,
      operations: ReadonlyArray<string>,
      at: number,
    ) => {
      file(id, report, at);

      for (const operation of operations) {
        sql.exec("INSERT OR REPLACE INTO answers (op, report) VALUES (?, ?)", operation, id);
      }
    },
    stop: (operations: ReadonlyArray<string>) => {
      for (const operation of operations) {
        sql.exec("INSERT OR IGNORE INTO answers (op, report) VALUES (?, ?)", operation, STOPPED);
      }
    },
    close: (child: string, operation: string, { once, aborted, report }: Closing, at: number) => {
      const [answer] = sql
        .exec("SELECT report FROM answers WHERE op = ?", operation)
        .toArray()
        .map((row) => String(row.report));

      if (answer === undefined || (answer === STOPPED && !aborted)) {
        file(`${child}:end:${once}`, report, at);
      }
    },
    batch: () => {
      const [open] = rows("acked = 0 AND batch IS NOT NULL ORDER BY seq LIMIT 1");

      const [first, ...rest] = rows("acked = 0 AND batch IS NULL ORDER BY seq LIMIT ?", MAX_BATCH);

      if (open === undefined && first !== undefined) {
        const within = rest.findIndex(
          (_, index) =>
            filesIn([first, ...rest.slice(0, index + 1)].map(({ report }) => report)).length >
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
        : {
            id: head.seq,
            sequences: frozen.map(({ seq }) => seq),
            reports: frozen.map(({ report }) => report),
          };
    },
    ack: (batch: number) => {
      sql.exec("UPDATE reports SET acked = 1 WHERE batch = ?", batch);
    },
  };
};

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
    return fail(NEEDED);
  }

  const files = filesIn([decoded.value]);

  if (files.length > MAX_FILES) {
    return fail(`A report takes at most ${MAX_FILES} files.`);
  }

  const [missing] = await host.missing(files);

  if (missing !== undefined) {
    return fail(`File ${missing} isn't in this chat.`);
  }

  const rejected = await host.file(callId, decoded.value);

  if (rejected !== undefined) {
    return fail(rejected.detail);
  }

  return {
    ...say("Reported."),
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
        decision: {
          type: "string",
          maxLength: SHORT_CHARS,
          description: "A decision the next person needs to know and why.",
        },
        next: {
          type: "string",
          maxLength: SHORT_CHARS,
          description: "The next action or unresolved risk for whoever continues.",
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
          description:
            "With blocked: who can answer. Your parent screens owner requests before they reach Desk.",
        },
        question: { type: "string", maxLength: SHORT_CHARS, description: "With blocked." },
        browser: {
          const: true,
          description:
            "With blocked and needs owner: adds a button that opens the page browse left open, so the owner can sign in or pass a check there.",
        },
        reason: { type: "string", maxLength: SHORT_CHARS, description: "With failed." },
      },
      required: ["status", "summary"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args, api) => runReport(host, args, api.callId),
  };

  return terminal(tool);
};
