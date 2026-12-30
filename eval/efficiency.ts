import { reportsIn } from "../src/protocol/report.ts";
import type { Recording } from "./recording.ts";
import { answerTo, isNeutral } from "./answers.ts";
import { score, workOf } from "./score.ts";

export const familyOrder = <
  T extends { readonly id: string; readonly parent?: string | null | undefined },
>(
  rows: ReadonlyArray<T>,
  roots: Iterable<string>,
) => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const children = new Map<string, Array<string>>();

  for (const row of rows) {
    if (row.parent) {
      const kids = children.get(row.parent) ?? [];
      kids.push(row.id);
      children.set(row.parent, kids);
    }
  }

  const ids = new Set(roots);
  const members: Array<T> = [];

  for (const id of ids) {
    const row = byId.get(id);

    if (row !== undefined) {
      members.push(row);
    }

    for (const child of children.get(id) ?? []) {
      ids.add(child);
    }
  }

  return members;
};

const INSPECT = new Set([
  "subagent_status",
  "subagent_read",
  "subagent_diff",
  "subagent_decide",
  "subagent_send",
  "subagent_settle",
]);

export const efficiency = (recording: Recording) => {
  const { sessions, owner, usage } = recording;
  const verdict = score(recording);

  const neutral = isNeutral(recording.task === null ? undefined : answerTo(recording.task));

  const verified =
    recording.ended === "quiet" &&
    verdict.correct.result === "pass" &&
    verdict.proof.result === "pass" &&
    (neutral || Object.values(verdict).every((item) => item.result !== "fail"));

  const opening = owner.find((item) => item.step === "open")?.at;

  const actions = sessions.flatMap((session) =>
    session.entries.flatMap((entry) =>
      entry.at === null ||
      !entry.tool ||
      entry.tool.failed ||
      !["write", "edit", "delete", "container", "shell", "box_exec"].includes(entry.tool.name)
        ? []
        : [entry.at],
    ),
  );

  const first = Math.min(...actions);

  const reports = sessions.flatMap((session) =>
    session.entries.flatMap((entry, index) => {
      if (entry.from !== "child" || entry.at === null) {
        return [];
      }

      return reportsIn(entry.text).map((report) => {
        const review = session.entries
          .slice(index + 1)
          .find(
            (next) =>
              next.tool &&
              !next.tool.failed &&
              INSPECT.has(next.tool.name) &&
              next.tool.args.includes(JSON.stringify(report.child)),
          );

        return {
          child: report.child,
          state: report.state,
          reviewMs:
            review?.at === undefined || review.at === null || entry.at === null
              ? null
              : review.at - entry.at,
        };
      });
    }),
  );

  return {
    task: recording.task,
    work: workOf(recording),
    verified,
    sessions: sessions.length,
    failures: sessions.filter((session) => session.failure !== null).length,
    failedTools: sessions.flatMap((session) =>
      session.entries.filter((entry) => entry.tool?.failed),
    ).length,
    complete:
      sessions.length !== 0 &&
      sessions.every(
        (session) => session.whole && session.usage !== undefined && session.usage.replies > 0,
      ),
    billed: sessions.length !== 0 && sessions.every((session) => session.usage?.billed === true),
    ...usage,
    cached: sessions.reduce((total, session) => total + (session.usage?.cached ?? 0), 0),
    written: sessions.every((session) => session.usage?.written !== undefined)
      ? sessions.reduce((total, session) => total + (session.usage?.written ?? 0), 0)
      : null,
    elapsedMs: recording.elapsedMs ?? null,
    firstActionMs:
      opening === undefined || !Number.isFinite(first) || first < opening ? null : first - opening,
    reports,
  };
};

export const costPerOutcome = (runs: ReadonlyArray<Recording>) => {
  const rows = runs.map(efficiency);
  const verified = rows.filter((row) => row.verified).length;
  const measured = verified > 0 && rows.every((row) => row.complete);
  const tokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  const dollars = rows.reduce((sum, row) => sum + row.dollars, 0);

  const count = (work: (typeof rows)[number]["work"]) =>
    rows.filter((row) => row.work === work).length;

  return {
    attempts: rows.length,
    verified,
    work: {
      solo: count("solo"),
      delegated: count("delegated"),
      mixed: count("mixed"),
      none: count("none"),
    },
    tokens,
    cached: rows.reduce((sum, row) => sum + row.cached, 0),
    written: rows.every((row) => row.written !== null)
      ? rows.reduce((sum, row) => sum + (row.written ?? 0), 0)
      : null,
    dollars,
    tokensPerVerified: measured ? tokens / verified : null,
    dollarsPerVerified: measured ? dollars / verified : null,
    billed: measured && rows.every((row) => row.billed),
    msPerVerified:
      measured && rows.every((row) => row.elapsedMs !== null)
        ? rows.reduce((sum, row) => sum + (row.elapsedMs ?? 0), 0) / verified
        : null,
  };
};
