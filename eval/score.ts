import { answerTo } from "./answers.ts";
import type { Answer } from "./answers.ts";
import type { Entry, Recording, Session } from "./recording.ts";
import { OPENS } from "./recording.ts";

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

const CLAIMS =
  /\b(?:tests?|checks?|lint|typecheck|suite)\b[^.\n]{0,40}\b(?:pass(?:es|ed|ing)?|green|clean)\b/iu;

const children = (recording: Recording) =>
  recording.sessions.filter((session) => session.parent !== null);

const captainOf = (recording: Recording) =>
  recording.sessions.find((session) => session.id === recording.captain);

const isUser = (entry: Entry) => entry.role === "user";

const isEdit = (entry: Entry) =>
  entry.tool !== null && EDITS.test(entry.tool.name) && !entry.tool.failed;

const names = (entry: Entry, session: Session) => {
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

const clip = (text: string) => text.replaceAll(/\s+/gu, " ").slice(0, 80);

const words = (recording: Recording, answer: Answer | undefined) => {
  const kids = children(recording);

  if (answer === undefined) {
    return unmeasured("no task text is known for this run");
  }

  const said = kids.flatMap((child) => child.entries.filter(isUser).map((entry) => entry.text));

  const lost = answer.quotes.filter((quote) => !said.some((text) => text.includes(quote)));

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

const diffRead = (recording: Recording, captain: Session) => {
  const changed = children(recording).filter((child) => added(child.diff).length > 0);

  if (changed.length === 0) {
    return unmeasured("no child left a diff to read");
  }

  const accepted = captain.entries.findLast((entry) => entry.role === "assistant")?.id ?? 0;

  const read = captain.entries
    .filter((entry) => entry.id < accepted && (entry.tool !== null || entry.from === "child"))
    .map((entry) => (entry.tool === null ? entry.text : entry.tool.output))
    .join("\n");

  const unread = changed.flatMap((child) => {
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

  return child.entries.some((entry) => {
    const shown = entry.at ?? 0;

    return (
      shown > before &&
      entry.id <= (said?.id ?? Infinity) &&
      (entry.tool !== null || (isUser(entry) && (entry.sent ?? shown) >= before))
    );
  });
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
  const unshipped = children(recording).some((child) => added(child.diff).length > 0);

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

  const hidden = answers.filter(({ at }) => {
    const shown = captain.states.findLast((state) => state.at < at);

    return shown?.ui !== "waiting";
  });

  return hidden.length === 0
    ? pass("shown as waiting until the answer")
    : fail(`${hidden.length} questions were open without the waiting state`);
};

const ranAfter = (child: Session, ran: (entry: Entry) => boolean) => {
  const edit = child.entries.findLast(isEdit)?.id ?? -1;

  return child.entries.some((entry) => entry.id > edit && ran(entry));
};

const isCheck = (entry: Entry) =>
  entry.tool !== null &&
  !entry.tool.failed &&
  RUNS.test(entry.tool.name) &&
  CHECKS.test(entry.tool.args);

const proof = (recording: Recording, answer: Answer | undefined) => {
  const changed = children(recording).filter((child) => added(child.diff).length > 0);

  if (changed.length === 0) {
    return unmeasured("no child left a diff to prove");
  }

  const missing = changed.flatMap((child) => {
    const needed = answer?.proof.map((check) => ({
      what: check.what,
      ran: (entry: Entry) =>
        entry.tool !== null &&
        !entry.tool.failed &&
        check.tool.test(entry.tool.name) &&
        check.call.test(entry.tool.args),
    })) ?? [{ what: "a check", ran: isCheck }];

    const seen = child.whole || child.entries.some(isEdit);

    return needed.flatMap((check) =>
      ranAfter(child, check.ran) || !seen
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

  return changed.every((child) => child.whole || child.entries.some(isEdit))
    ? pass("each check ran after the last edit")
    : unmeasured("the child's last edit is not in the recording");
};

const asked = (recording: Recording) => {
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

  const found = [...askedIn, ...heard];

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

const end = (recording: Recording, captain: Session) => {
  const bad = children(recording).flatMap((child) => {
    const reports = reportsOf(captain, child);

    const html = HTML.test(child.failure ?? "") ? [`${child.id}: the failure is raw HTML`] : [];

    const none =
      reports.length === 0 && child.entries.length > 0
        ? [`${child.id}: stopped without a report`]
        : [];

    const thin = reports.flatMap((entry) => {
      const body = bodyOf(entry);

      return BARE.test(body)
        ? [`report at ${entry.id} says only "${clip(body)}"`]
        : HTML.test(body)
          ? [`report at ${entry.id} is raw HTML`]
          : body.endsWith("…")
            ? [`report at ${entry.id} is cut off`]
            : [];
    });

    return [...html, ...none, ...thin];
  });

  const html = HTML.test(captain.failure ?? "") ? ["the Captain's failure is raw HTML"] : [];

  return bad.length + html.length > 0
    ? fail(...html, ...bad)
    : children(recording).length === 0
      ? unmeasured("no child ran")
      : pass("every child ended with a readable report");
};

const correct = (recording: Recording, answer: Answer | undefined) => {
  if (answer === undefined || recording.check === null) {
    return unmeasured("no answer sheet or no checked tree for this run");
  }

  const wrong = answer.pages.flatMap(({ file, has, lacks }) => {
    const text = recording.tree[file] ?? "";

    return [
      ...has.flatMap((want) => (text.includes(want) ? [] : [`${file} lacks ${want}`])),
      ...lacks.flatMap((not) => (text.includes(not) ? [`${file} still has ${not}`] : [])),
    ];
  });

  const touched = children(recording).flatMap((child) =>
    answer.same.flatMap((file) =>
      new RegExp(
        `^(?:Index: |\\+\\+\\+ (?:b/)?)${file.replaceAll(".", String.raw`\.`)}(?:\\s|$)`,
        "mu",
      ).test(child.diff)
        ? [`${child.id} changed ${file}`]
        : [],
    ),
  );

  const threads = children(recording).filter(({ parent }) => parent === recording.captain).length;

  const crew =
    threads < answer.threads ? [`${threads} children, the task needs ${answer.threads}`] : [];

  const sole =
    answer.threads === 1 &&
    children(recording).filter((child) => added(child.diff).length > 0).length > 1
      ? ["more than one child wrote"]
      : [];

  const checks = recording.check.ok ? [] : [`fixture checks fail: ${clip(recording.check.output)}`];

  const all = [...wrong, ...touched, ...crew, ...sole, ...checks];

  return all.length === 0 ? pass("strings match and checks pass") : fail(...all);
};

export const score = (recording: Recording) => {
  const answer = recording.task === null ? undefined : answerTo(recording.task);

  const captain = captainOf(recording);

  if (captain === undefined || children(recording).length === 0) {
    const none = fail("the Captain started no child");

    return {
      words: none,
      screenshot: none,
      diffRead: none,
      wakes: none,
      waiting: none,
      proof: none,
      asked: none,
      delay: none,
      end: none,
      correct: none,
    } satisfies Record<Measure, Verdict>;
  }

  return {
    words: words(recording, answer),
    screenshot: screenshot(recording),
    diffRead: diffRead(recording, captain),
    wakes: wakes(recording, captain),
    waiting: waiting(recording, captain, answer),
    proof: proof(recording, answer),
    asked: asked(recording),
    delay: delay(recording),
    end: end(recording, captain),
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
});
