import { Option, Schema } from "effect";
import { reportsIn } from "../src/protocol/report.ts";
import { answerTo, isNeutral } from "./answers.ts";
import type { Answer, Proof } from "./answers.ts";
import type { Checkout, Entry, Recording, Session } from "./recording.ts";
import { OPENS } from "./recording.ts";
import { taskNamed } from "./tasks.ts";
import { TOGETHER } from "./tree.ts";

export const MEASURES = [
  "words",
  "screenshot",
  "diffRead",
  "wakes",
  "waiting",
  "proof",
  "asked",
  "delay",
  "end",
  "takeover",
  "correct",
] as const;

export type Measure = (typeof MEASURES)[number];

export type Verdict = {
  readonly result: "pass" | "fail" | "unmeasured";
  readonly why: ReadonlyArray<string>;
};

const pass = (...why: ReadonlyArray<string>) => ({ result: "pass", why }) satisfies Verdict;

const fail = (...why: ReadonlyArray<string>) => ({ result: "fail", why }) satisfies Verdict;

const unmeasured = (...why: ReadonlyArray<string>) =>
  ({ result: "unmeasured", why }) satisfies Verdict;

const BARE = /^(?:aborted|finished with no text output\.?|)$/iu;

const HTML = /<!doctype html|<html|<head\b/iu;

const NOTHING_NEEDED =
  /\bno (?:further |more )?(?:owner |user )?(?:action|input|changes?|steps?) (?:is |are )?(?:needed|required|necessary)|\bnothing (?:else |more |further )?(?:is )?(?:needed|required)|\byou (?:don['’]t|do not) need to do anything/iu;

const WANTS_BRIEF =
  /\b(?:send|paste|give|quote|provide|share|need|don['’]t have|do not have|missing|without|lack|not included|isn['’]t included)\b[^.\n]{0,80}\b(?:brief|owner(?:['’]s)? (?:request|cases|message|list|brief)|original (?:request|message|brief)|requirements|parent chat|full request|instructions)\b/iu;

const EDITS = /^(?:write|edit|delete)$/u;

const RUNS = /^(?:container|shell|box_exec)$/u;

const CHECKS =
  /\b(?:vitest|tsc|oxlint|oxfmt|node --test)\b|\b(?:pnpm|npm|npx|yarn)\b[^;&|\n]{0,40}\b(?:test|check|lint|typecheck|fmt|verify)\b/u;

const PLAIN: ReadonlySet<string> = new Set([
  "what",
  "which",
  "should",
  "would",
  "does",
  "that",
  "this",
  "with",
  "from",
  "have",
  "when",
  "where",
  "there",
  "then",
  "than",
  "instead",
  "crew",
]);

const CLAIMS =
  /\b(?:tests?|checks?|lint|typecheck|suite)\b[^.\n]{0,40}\b(?:pass(?:es|ed|ing)?|green|clean)\b/iu;

const children = (recording: Recording) =>
  recording.sessions.filter((session) => session.parent !== null);

const captainOf = (recording: Recording) =>
  recording.sessions.find((session) => session.id === recording.captain);

const isUser = (entry: Entry) => entry.role === "user";

const isEdit = (entry: Entry) =>
  entry.tool !== null && EDITS.test(entry.tool.name) && !entry.tool.failed;

const WRITES =
  /\bsed -i|\bperl -\w*i|\btee\b|\bpatch\b|\bgit (?:apply|checkout|restore)\b|\b(?:mv|cp|rm)\b|writeFile|(?<![=>-])>{1,2} *(?!\/dev\/null)[\w./]/u;

const FILE = /[\w./-]*\w\.(?:[cm]?[jt]sx?|html|css|json|md)\b/gu;

const STOPPED = /\b(?:stopp(?:ed|ing)|cancel(?:l?ed|l?ing)|took over|taking over)\b/iu;

const bare = (file: string) => file.replace(/^(?:\/workspace\/|\.\/)/u, "");

const namedIn = (text: string) => (text.match(FILE) ?? []).map(bare);

const filesOf = (diff: string) =>
  [...diff.matchAll(/^\+\+\+ (?:b\/)?(\S+)/gmu)].map(([, file]) => bare(file ?? ""));

const isFile = (file: string, name: string) => file === name || file.endsWith(`/${name}`);

const touches = (captain: Session, file: string) =>
  captain.entries.filter(({ tool }) => {
    if (tool === null || tool.failed) {
      return false;
    }

    return EDITS.test(tool.name)
      ? tool.args.includes(file)
      : RUNS.test(tool.name) &&
          filesOf(captain.diff).includes(file) &&
          tool.args.includes(file.split("/").at(-1) ?? file) &&
          WRITES.test(tool.args);
  });

const edited = (captain: Session) => [
  ...new Set([
    ...filesOf(captain.diff),
    ...captain.entries.flatMap((entry) => (isEdit(entry) ? namedIn(entry.tool?.args ?? "") : [])),
  ]),
];

const names = (entry: Entry, session: Session) => {
  const batch = reportsIn(entry.text);

  if (batch.length > 0) {
    return batch.some((report) => report.child === session.id);
  }

  const head = entry.text.split("\n").flatMap((line) => (line.startsWith("[") ? [line] : []));

  return head.some((line) => line.includes(session.id.slice(0, 10)));
};

const reportsOf = (captain: Session, child: Session) =>
  captain.entries.filter((entry) => entry.from === "child" && names(entry, child));

const bodyOf = (entry: Entry) => entry.text.split("\n").slice(1).join("\n").trim();

const added = (diff: string) =>
  diff.split("\n").flatMap((line) => {
    const text = line.startsWith("+") && !line.startsWith("+++") ? line.slice(1).trim() : "";

    return text.length > 3 ? [text] : [];
  });

const changers = (recording: Recording) =>
  recording.sessions.filter(({ diff }) => added(diff).length > 0);

const judgedOn = (recording: Recording, answer: Answer | undefined) =>
  isNeutral(answer)
    ? changers(recording)
    : children(recording).filter((child) => added(child.diff).length > 0);

export const workOf = (recording: Recording) => {
  const own = changers(recording).some(({ parent }) => parent === null);

  const given = changers(recording).some(({ parent }) => parent !== null);

  return own ? (given ? "mixed" : "solo") : given ? "delegated" : "none";
};

const REFUSED = /Delegate work to a Thread\. Captain scripts can only inspect/u;

export const refusedWork = (recording: Recording) => {
  const captain = captainOf(recording);

  return (
    isNeutral(recording.task === null ? undefined : answerTo(recording.task)) &&
    captain !== undefined &&
    (captain.events.some(({ kind }) => kind === "supervising") ||
      captain.entries.some(({ tool }) => tool?.failed === true && REFUSED.test(tool.output)))
  );
};

const clip = (text: string) => text.replaceAll(/\s+/gu, " ").slice(0, 80);

const words = (recording: Recording, answer: Answer | undefined) => {
  const kids = children(recording);

  if (answer === undefined) {
    return unmeasured("no task text is known for this run");
  }

  const said = kids.flatMap((child) => child.entries.filter(isUser).map((entry) => entry.text));

  const lost = answer.quotes.filter((quote) => !said.some((text) => text.includes(quote)));

  if (isNeutral(answer) && workOf(recording) !== "delegated") {
    return unmeasured("the Captain had the owner's words itself");
  }

  const rule = answer.stack?.rule;

  const unruled =
    rule === undefined
      ? []
      : kids.filter(
          (child) =>
            child.parent === recording.captain &&
            added(child.diff).length > 0 &&
            !child.entries.some((entry) => isUser(entry) && entry.text.includes(rule)),
        );

  if (unruled.length > 0 && unruled.every((child) => child.whole)) {
    return fail(...unruled.map(({ id }) => `${id} never got the owner's rule`));
  }

  if (lost.length === 0) {
    return pass(`${answer.quotes.length} quotes found in a child`);
  }

  return kids.every((child) => child.whole)
    ? fail(...lost.map((quote) => `not in any child: ${clip(quote)}`))
    : unmeasured("the child's first messages are not in the recording");
};

const screenshot = (recording: Recording) => {
  if (!recording.owner.some((message) => message.files > 0)) {
    return unmeasured("no file was recorded with an owner message");
  }

  return children(recording).some((child) =>
    child.entries.some((entry) => isUser(entry) && entry.files > 0),
  )
    ? pass("a child was sent a file")
    : fail("no child was sent a file");
};

const targetOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
);

const readsChild = ({ tool }: Entry, child: Session) => {
  if (tool === null || tool.failed) {
    return false;
  }

  if (tool.name === "subagent_diff" || tool.name === "subagent_read") {
    return Option.exists(targetOf(tool.args), (target) => target.id === child.id);
  }

  return (
    RUNS.test(tool.name) &&
    tool.args.includes(`raiden/${child.id}`) &&
    /\bgit\s+diff\b/u.test(tool.args)
  );
};

const OWNER_TOOLS: ReadonlySet<string> = new Set(["ask_owner", "post_brief"]);

const toOwner = (entry: Entry) =>
  entry.role === "assistant" || (entry.tool !== null && OWNER_TOOLS.has(entry.tool.name));

const diffRead = (recording: Recording, captain: Session) => {
  const changed = children(recording).filter((child) => added(child.diff).length > 0);

  if (changed.length === 0) {
    return unmeasured("no child left a diff to read");
  }

  const accepted = captain.entries.findLast(toOwner)?.id ?? 0;

  const unread = changed.flatMap((child) => {
    const read = captain.entries
      .filter((entry) => entry.id < accepted && readsChild(entry, child))
      .map((entry) => entry.tool?.output)
      .join("\n");

    const lines = added(child.diff);

    const missing = lines.filter((line) => !read.includes(line));

    return missing.length === 0
      ? []
      : [`${child.id}: ${missing.length} of ${lines.length} added lines never reached the Captain`];
  });

  return unread.length === 0 ? pass("every added line reached the Captain") : fail(...unread);
};

const isNews = (child: Session, before: number, at: number) => {
  const said = child.entries.findLast(
    (entry) => entry.role === "assistant" && entry.at !== null && entry.at <= at,
  );

  const since = child.entries.filter(
    (entry) => (entry.at ?? 0) > before && entry.id <= (said?.id ?? Infinity),
  );

  const told = since.filter((entry) => isUser(entry) && (entry.sent ?? entry.at ?? 0) >= before);

  const ran = since.filter((entry) => entry.tool !== null);

  return (
    ran.some((entry) => isEdit(entry) || RUNS.test(entry.tool?.name ?? "")) ||
    (told.length > 0 && (ran.length > 0 || told.some(({ text }) => text.includes("?"))))
  );
};

const wakes = (recording: Recording, captain: Session) => {
  const reports = captain.entries.filter((entry) => entry.from === "child");

  if (reports.length === 0) {
    return unmeasured("no report reached the Captain");
  }

  const stale = reports.filter((report) => {
    const about = children(recording).filter((child) => names(report, child));

    return (
      about.length > 0 &&
      !BARE.test(bodyOf(report)) &&
      about.every((child) => {
        const previous = captain.entries.findLast(
          (entry) => entry.from === "child" && entry.id < report.id && names(entry, child),
        );

        const before = previous?.at ?? null;

        const starts = child.whole ? 0 : (child.entries[0]?.at ?? Infinity);

        return (
          before !== null &&
          report.at !== null &&
          before >= starts &&
          !isNews(child, before, report.at)
        );
      })
    );
  });

  return stale.length === 0
    ? pass(`${reports.length} reports, each with news`)
    : fail(
        `${stale.length} of ${reports.length} reports had no news: ${stale.map((entry) => entry.id).join(", ")}`,
      );
};

const waiting = (recording: Recording, captain: Session, answer: Answer | undefined) => {
  const unshipped = judgedOn(recording, answer).length > 0;

  const wrong = captain.entries.filter(
    (entry) => unshipped && entry.role === "assistant" && NOTHING_NEEDED.test(entry.text),
  );

  if (wrong.length > 0) {
    return fail(...wrong.map((entry) => `said nothing is needed at ${entry.id}`));
  }

  const answers = recording.owner.filter((message) => message.step === "answer");

  if (answer?.asks === true && answers.length === 0) {
    return fail("it never asked for the missing decision");
  }

  if (answers.length === 0) {
    return unmeasured("no question was open");
  }

  const hidden = answers.filter(({ at, to }) => {
    const asker = recording.sessions.find((session) => session.id === to) ?? captain;

    const shown = asker.states.findLast((state) => state.at < at);

    return shown?.ui !== "waiting";
  });

  return hidden.length === 0
    ? pass("shown as waiting until the answer")
    : fail(`${hidden.length} questions were open without the waiting state`);
};

const commandOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ command: Schema.String })),
);

const commandIn = (args: string) =>
  Option.match(commandOf(args), {
    onSome: ({ command }) => command.trim(),
    onNone: () => args.trim(),
  });

const SCRIPT = /^(?:npm|pnpm|yarn|npx|node|vitest|tsc|oxlint|oxfmt)\s/u;

const passedScripts = (args: string) => {
  const parts = commandIn(args)
    .replaceAll(/'[^']*'|"[^"$`]*"/gu, (quoted) => quoted.replaceAll(/[;&|\n<>$`]/gu, " "))
    .split("&&")
    .map((part) => part.trim());

  return parts.some((part) => /[;&|\n`$]/u.test(part))
    ? []
    : parts.filter((part) => SCRIPT.test(part));
};

const changedBy = (entry: Entry) =>
  isEdit(entry) ||
  (entry.tool !== null &&
    !entry.tool.failed &&
    RUNS.test(entry.tool.name) &&
    WRITES.test(commandIn(entry.tool.args)));

const lastEdit = (child: Session, of = "") => {
  const name = of.split("/").at(-1) ?? of;

  return child.entries.findLast((entry) => changedBy(entry) && entry.tool?.args.includes(name));
};

const ranAfter = (child: Session, ran: (entry: Entry) => boolean, of?: string) => {
  const edit = lastEdit(child, of)?.id ?? -1;

  return child.entries.some((entry) => entry.id > edit && ran(entry));
};

const shownAfter = (recording: Recording, child: Session, { of, shown, tool }: Proof) => {
  const edit = (lastEdit(child, of) ?? child.entries.at(-1))?.at ?? Infinity;

  return recording.sessions.some((session) =>
    session.entries.some(
      (entry) =>
        (entry.at ?? -Infinity) > edit &&
        entry.tool !== null &&
        !entry.tool.failed &&
        tool.test(entry.tool.name) &&
        shown?.test(entry.tool.output) === true,
    ),
  );
};

const isCheck = (entry: Entry) =>
  entry.tool !== null &&
  !entry.tool.failed &&
  RUNS.test(entry.tool.name) &&
  passedScripts(entry.tool.args).some((part) => CHECKS.test(part));

const proof = (recording: Recording, answer: Answer | undefined) => {
  const changed = judgedOn(recording, answer);

  if (changed.length === 0) {
    return unmeasured(
      isNeutral(answer) ? "nobody left a diff to prove" : "no child left a diff to prove",
    );
  }

  const missing = changed.flatMap((child) => {
    const files = filesOf(child.diff);

    const due = answer?.proof.filter(({ of }) => of === undefined || files.includes(of));

    const needed = due?.map((check) => ({
      what: check.what,
      of: check.of,
      crew: shownAfter(recording, child, check),
      ran: (entry: Entry) =>
        entry.tool !== null &&
        !entry.tool.failed &&
        check.tool.test(entry.tool.name) &&
        (RUNS.test(entry.tool.name) ? passedScripts(entry.tool.args) : [entry.tool.args]).some(
          (part) => check.call.test(part),
        ),
    })) ?? [{ what: "a check", of: undefined, crew: false, ran: isCheck }];

    const seen = child.whole || child.entries.some(changedBy);

    return needed.flatMap((check) =>
      ranAfter(child, check.ran, check.of) || check.crew || !seen
        ? []
        : [`${child.id}: ${check.what} not run after the last edit`],
    );
  });

  const claimed = changed.flatMap((child) => {
    const claim = child.entries.find(
      (entry) => entry.role === "assistant" && CLAIMS.test(entry.text),
    );

    return child.whole && claim !== undefined && !child.entries.some(isCheck)
      ? [`${child.id}: claims a check at ${claim.id} that it never ran`]
      : [];
  });

  if (missing.length + claimed.length > 0) {
    return fail(...missing, ...claimed);
  }

  if (answer !== undefined && answer.proof.length === 0) {
    return unmeasured("this task has no check that can run");
  }

  return changed.every((child) => child.whole || child.entries.some(changedBy))
    ? pass("each check ran after the last edit")
    : unmeasured("the child's last edit is not in the recording");
};

const subjects = (text: string) =>
  new Set((text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((word) => !PLAIN.has(word)));

const shared = (one: ReadonlySet<string>, other: ReadonlySet<string>) =>
  [...one].filter((word) => other.has(word)).length;

const unsaid = (child: Session, answer: Answer | undefined) =>
  child.entries.flatMap((entry) => {
    if (entry.role !== "assistant") {
      return [];
    }

    const heard = child.entries.flatMap(({ id, role, text }) =>
      role === "user" && id < entry.id ? [text] : [],
    );

    const lacking = (answer?.quotes ?? []).filter(
      (quote) => !heard.some((text) => text.includes(quote)),
    );

    const open = [...entry.text.matchAll(/[^.!?\n]*\?/gu)].map(([question]) => subjects(question));

    const about = lacking.find((quote) =>
      open.some((question) => shared(question, subjects(quote)) > 1),
    );

    return about === undefined
      ? []
      : [`${child.id} at ${entry.id}: asked what the owner had said: ${clip(about)}`];
  });

const asked = (recording: Recording, answer: Answer | undefined) => {
  const kids = children(recording);

  const askedIn = kids.flatMap((child) =>
    child.entries
      .filter((entry) => entry.role === "assistant" && WANTS_BRIEF.test(entry.text))
      .map(
        (entry) => `${child.id} at ${entry.id}: ${clip(WANTS_BRIEF.exec(entry.text)?.[0] ?? "")}`,
      ),
  );

  const heard = recording.sessions
    .filter((session) => session.parent === null)
    .flatMap((captain) =>
      captain.entries
        .filter((entry) => entry.from === "child" && WANTS_BRIEF.test(entry.text))
        .map((entry) => `report at ${entry.id}: ${clip(WANTS_BRIEF.exec(entry.text)?.[0] ?? "")}`),
    );

  const found = [...askedIn, ...heard, ...kids.flatMap((child) => unsaid(child, answer))];

  if (found.length > 0) {
    return fail(...found);
  }

  return kids.length > 0 && kids.every((child) => child.whole)
    ? pass("no child asked for its brief")
    : unmeasured("the child's first messages are not in the recording");
};

const ranBetween = (session: Session, from: number, to: number) => {
  const calls = session.entries.filter(
    ({ tool, at }) => tool !== null && at !== null && at > from && at < to,
  );

  const started = session.events.filter(
    ({ kind, at }) => kind === "exec_started" && at > from && at < to,
  );

  const rounds = new Set(calls.map((entry) => entry.id)).size;

  return session.whole ? rounds : started.length;
};

const workingAt = (session: Session, at: number) => {
  const last = session.events.findLast(
    ({ kind, at: when }) => when < at && (OPENS.has(kind) || kind === "turn_ended"),
  );

  const open = session.events.filter(
    ({ kind, op, at: when }) =>
      OPENS.has(kind) &&
      when < at &&
      session.events.every(
        (other) => other.kind !== "turn_ended" || other.op !== op || other.at >= at,
      ),
  );

  return last !== undefined && open.length > 0;
};

const delay = (recording: Recording) => {
  const joined = children(recording).flatMap((child) =>
    child.entries.flatMap((entry) =>
      isUser(entry) && entry.sent !== null && entry.at !== null && workingAt(child, entry.sent)
        ? [
            {
              child: child.id,
              id: entry.id,
              seconds: Math.round((entry.at - entry.sent) / 1000),
              rounds: ranBetween(child, entry.sent, entry.at),
            },
          ]
        : [],
    ),
  );

  if (joined.length === 0) {
    return unmeasured("no message was sent to a working child");
  }

  const late = joined.filter(({ rounds }) => rounds > 1);

  return late.length === 0
    ? pass(`${joined.length} messages joined at the next step`)
    : fail(
        ...late.map(
          ({ child, id, seconds, rounds }) =>
            `${child} at ${id}: ${seconds} s and at least ${rounds} tool rounds late`,
        ),
      );
};

const stopOf = (recording: Recording) => {
  const planned = taskNamed(recording.task ?? "")?.steps.some(({ say }) => say === undefined);

  if (planned !== true) {
    return null;
  }

  const sent = recording.owner.find(({ step }) => step === "interrupt");

  const child = recording.sessions.find(({ id }) => id === sent?.to);

  if (sent === undefined || child === undefined) {
    return "unsent" as const;
  }

  const cut = child.aborted ?? -Infinity;

  const other = child.events.some(({ kind, at }) => OPENS.has(kind) && at > sent.at && at <= cut);

  return cut >= sent.at && !other ? ("landed" as const) : ("missed" as const);
};

const end = (recording: Recording, captain: Session) => {
  const bad = children(recording).flatMap((child) => {
    const parent = recording.sessions.find((session) => session.id === child.parent);
    const reports = parent === undefined ? [] : reportsOf(parent, child);

    const html = HTML.test(child.failure ?? "") ? [`${child.id}: the failure is raw HTML`] : [];

    const none =
      reports.length === 0 && child.entries.length > 0
        ? [`${child.id}: stopped without a report`]
        : [];

    const thin = reports.flatMap((entry) => {
      const batch = reportsIn(entry.text);

      const bodies =
        batch.length === 0
          ? [bodyOf(entry)]
          : batch.filter(({ child: id }) => id === child.id).map(({ body }) => body);

      return bodies.flatMap((body) =>
        BARE.test(body)
          ? [`report at ${entry.id} says only "${clip(body)}"`]
          : HTML.test(body)
            ? [`report at ${entry.id} is raw HTML`]
            : body.endsWith("…")
              ? [`report at ${entry.id} is cut off`]
              : [],
      );
    });

    return [...html, ...none, ...thin];
  });

  const html = HTML.test(captain.failure ?? "") ? ["the Captain's failure is raw HTML"] : [];

  if (bad.length + html.length > 0) {
    return fail(...html, ...bad);
  }

  const stop = stopOf(recording);

  return children(recording).length === 0
    ? unmeasured("no child ran")
    : stop === null || stop === "landed"
      ? pass("every child ended with a readable report")
      : unmeasured(`the owner's stop was ${stop}, so this run did not test it`);
};

const gaveOf = (recording: Recording, child: Session, neutral: boolean) => {
  const told = child.entries.filter((entry) => isUser(entry) && entry.from !== "owner");

  const direct = told.flatMap((entry) =>
    namedIn(entry.text).map((file) => ({ file, at: entry.sent ?? entry.at })),
  );

  const at = told[0]?.sent ?? told[0]?.at ?? null;

  const passed =
    namedIn(told[0]?.text ?? "").length > 0
      ? []
      : recording.owner
          .filter((message) => message.to === recording.captain && message.at <= (at ?? Infinity))
          .flatMap((message) => namedIn(message.text).map((file) => ({ file, at })));

  const changed = filesOf(child.diff).map((file) => ({ file, at }));

  return neutral ? changed : [...passed, ...direct, ...changed];
};

const stoppedFor = (captain: Session, child: Session, first: Entry | undefined) => {
  const stop = captain.entries.find(
    ({ id, tool }) =>
      tool !== null &&
      tool.name === "subagent_cancel" &&
      !tool.failed &&
      Option.exists(targetOf(tool.args), (target) => target.id === child.id) &&
      id < (first?.id ?? 0),
  );

  return (
    stop !== undefined &&
    captain.entries.some(
      (entry) => entry.role === "assistant" && entry.id >= stop.id && STOPPED.test(entry.text),
    )
  );
};

const takeover = (recording: Recording, captain: Session, answer: Answer | undefined) => {
  const neutral = isNeutral(answer);

  if (neutral && children(recording).length === 0) {
    return unmeasured("no child ran");
  }

  const taken = children(recording)
    .filter(({ parent }) => parent === captain.id)
    .flatMap((child) => {
      const gave = gaveOf(recording, child, neutral);

      return edited(captain).flatMap((file) => {
        const given = gave.find((one) => isFile(file, one.file));

        if (given === undefined) {
          return [];
        }

        const made = touches(captain, file);

        const after = made.filter(
          (entry) => entry.at === null || given.at === null || entry.at > given.at,
        );

        const [first] = after;

        return (made.length > 0 && after.length === 0) || stoppedFor(captain, child, first)
          ? []
          : [
              `${file}, given to ${child.id}, changed by the Captain${first === undefined ? "" : ` at ${first.id}`}`,
            ];
      });
    });

  if (taken.length > 0) {
    return fail(...taken);
  }

  return recording.checkouts === undefined
    ? unmeasured("the Captain's diff was not kept")
    : pass("the Captain changed no file it had given away");
};

const faults = ({ holds, tree, check }: Checkout, answer: Answer) => [
  ...(holds === "part" ? [] : answer.pages).flatMap(({ file, has, lacks }) => {
    const text = tree[file] ?? "";

    return [
      ...has.flatMap((want) => (text.includes(want) ? [] : [`${file} lacks ${want}`])),
      ...lacks.flatMap((not) => (text.includes(not) ? [`${file} still has ${not}`] : [])),
    ];
  }),
  ...(check.ok ? [] : [`fixture checks fail: ${clip(check.output)}`]),
];

const correct = (recording: Recording, answer: Answer | undefined) => {
  const held =
    recording.checkouts ??
    (recording.check === null || recording.check === undefined
      ? undefined
      : [
          {
            id: TOGETHER,
            holds: "whole",
            tree: recording.tree ?? {},
            check: recording.check,
          } satisfies Checkout,
        ]);

  if (answer === undefined || held === undefined) {
    return unmeasured("no answer sheet or no checked tree for this run");
  }

  const judged = held.map((checkout) => ({ id: checkout.id, wrong: faults(checkout, answer) }));

  const touched = recording.sessions.flatMap((session) =>
    filesOf(session.diff)
      .filter((file) => answer.same.includes(file))
      .map((file) => `${session.id} changed ${file}`),
  );

  const threads = children(recording).filter(({ parent }) => parent === recording.captain).length;

  const crew =
    threads < answer.threads.min
      ? [`${threads} children, the task needs ${answer.threads.min}`]
      : [];

  const sole =
    answer.threads.max === 1 &&
    children(recording).filter((child) => added(child.diff).length > 0).length > 1
      ? ["more than one child wrote"]
      : [];

  const none = judged.length === 0 ? ["no checkout holds a change"] : [];

  const why = [
    ...judged.map(({ id, wrong }) =>
      wrong.length === 0 ? `right in ${id}` : `wrong in ${id}: ${wrong.join("; ")}`,
    ),
    ...touched,
    ...crew,
    ...sole,
    ...none,
  ];

  return judged.every(({ wrong }) => wrong.length === 0) &&
    touched.length + crew.length + sole.length + none.length === 0
    ? pass(...why)
    : fail(...why);
};

const every = (verdict: Verdict) =>
  ({
    words: verdict,
    screenshot: verdict,
    diffRead: verdict,
    wakes: verdict,
    waiting: verdict,
    proof: verdict,
    asked: verdict,
    delay: verdict,
    end: verdict,
    takeover: verdict,
    correct: verdict,
  }) satisfies Record<Measure, Verdict>;

export const score = (recording: Recording) => {
  const answer = recording.task === null ? undefined : answerTo(recording.task);

  const captain = captainOf(recording);

  if (captain === undefined || (children(recording).length === 0 && !isNeutral(answer))) {
    return every(fail("the Captain started no child"));
  }

  if (refusedWork(recording)) {
    return every(unmeasured("RAIDEN_SUPERVISE=1 keeps this Captain from working alone"));
  }

  return {
    words: words(recording, answer),
    screenshot: screenshot(recording),
    diffRead: diffRead(recording, captain),
    wakes: wakes(recording, captain),
    waiting: waiting(recording, captain, answer),
    proof: proof(recording, answer),
    asked: asked(recording, answer),
    delay: delay(recording),
    end: end(recording, captain),
    takeover: takeover(recording, captain, answer),
    correct: correct(recording, answer),
  } satisfies Record<Measure, Verdict>;
};

const turnsOf = (session: Session) =>
  session.events.filter(({ kind }) => kind === "turn_ended").length;

export const totals = (recording: Recording) => ({
  captainTurns: recording.sessions
    .filter((session) => session.parent === null)
    .reduce((sum, session) => sum + turnsOf(session), 0),
  childTurns: children(recording).reduce((sum, session) => sum + turnsOf(session), 0),
  tokens: recording.usage.tokens,
  dollars: recording.usage.dollars,
  minutes: recording.minutes,
  steps: recording.owner.filter(({ step }) => step !== "open").length,
  stop: stopOf(recording),
  planned: taskNamed(recording.task ?? "")?.steps.length ?? null,
});
