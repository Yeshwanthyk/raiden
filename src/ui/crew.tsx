import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useRef, useState } from "react";
import type { Row } from "../protocol/home.ts";
import { crewOf, displayName, subagentsOf, threadsOf } from "../protocol/list.ts";
import type { Rows } from "../protocol/list.ts";
import { Ui } from "../session/state.ts";
import { TierBadge } from "./captain.tsx";
import { DotGrid, Icon } from "./icon.tsx";
import { markOf, slotOf, StatusMark } from "./layout.tsx";
import { Markdown } from "./markdown.tsx";
import { Reveal, Tick } from "./motion.tsx";
import { markSeen } from "./sessions.tsx";

const RECENT = 24 * 60 * 60 * 1000;

const NAMED = 3;

const REPORT = /^\[(captain|thread|subagent) ([\s\S]+?) \(([^()\s]{1,10})\)\]\n([\s\S]*)$/u;

export type Report = {
  readonly tier: string;
  readonly label: string;
  readonly child: string;
  readonly body: string;
};

export const reportOf = (text: string) => {
  const [, tier, label, child, body] = REPORT.exec(text) ?? [];

  if (tier === undefined || label === undefined || child === undefined || body === undefined) {
    return undefined;
  }

  const report: Report = { tier, label, child, body };

  return report;
};

export const rosterOf = (rows: Rows, session: string, now: number) =>
  crewOf(rows, session).filter((row) => {
    if (row.settled === true) {
      return false;
    }

    const mark = markOf(row, false, now);

    return (
      row.kind !== "subagent" ||
      mark === "working" ||
      mark === "unseen" ||
      now - row.updated < RECENT
    );
  });

const needs = (row: Row, now: number) => {
  const mark = markOf(row, false, now);

  if (mark === "unseen") {
    return "finished";
  }

  if (mark !== "failed" || now - row.updated > RECENT) {
    return undefined;
  }

  return Ui.guards.error(row.ui) && (row.ui.cause === "sign_in" || row.ui.cause === "blocked")
    ? "needs you"
    : "failed";
};

const CrewLink = ({ row }: { row: Row }) => (
  <Link to="/s/$sessionId" params={{ sessionId: row.id }} className="crew-link">
    {displayName(row)}
  </Link>
);

const Attention = ({ rows, now }: { rows: ReadonlyArray<Row>; now: number }) => (
  <p className="crew-line" data-tone="signal">
    <span className="crew-text">
      <DotGrid tone="signal" />
      {rows.map((row, index) => (
        <Fragment key={row.id}>
          {index === 0 ? null : ", "}
          <CrewLink row={row} /> {needs(row, now)}
        </Fragment>
      ))}
    </span>
  </p>
);

const Waiting = ({ rows }: { rows: ReadonlyArray<Row> }) => {
  const named = rows.slice(0, NAMED);

  const more = rows.length - named.length;

  return (
    <p className="crew-line" data-tone="working">
      <span className="crew-text">
        <DotGrid tone="working" />
        Waiting on{" "}
        {named.map((row, index) => (
          <Fragment key={row.id}>
            {index === 0 ? null : more === 0 && index === named.length - 1 ? ", and " : ", "}
            <CrewLink row={row} />
          </Fragment>
        ))}
        {more === 0 ? null : ` and ${more} more`}
      </span>
    </p>
  );
};

const DrawerRow = ({ row, now, nested }: { row: Row; now: number; nested: boolean }) => (
  <Link
    to="/s/$sessionId"
    params={{ sessionId: row.id }}
    className="crew-row pressable"
    data-nested={nested || undefined}
    data-crew={row.id}
  >
    <StatusMark mark={markOf(row, false, now)} />
    <span className="crew-row-title">{displayName(row)}</span>
    <TierBadge kind={row.kind} />
    <span className="crew-row-slot tabular">{slotOf(row, now)}</span>
  </Link>
);

export const CrewBar = ({ rows, session, now }: { rows: Rows; session: string; now: number }) => {
  const [open, setOpen] = useState(false);

  const roster = rosterOf(rows, session, now);

  const shown = useRef<ReadonlyArray<Row>>([]);

  useEffect(() => {
    shown.current = roster.filter((row) => row.kind === "subagent");
  }, [roster]);

  useEffect(
    () => () => {
      for (const row of shown.current) {
        markSeen(row.id, row.rev);
      }
    },
    [],
  );

  const listed = new Set(roster.map((row) => row.id));

  const attention = roster.filter((row) => needs(row, now) !== undefined);

  const waiting = roster.filter((row) => markOf(row, false, now) === "working");

  const threads = threadsOf(rows, session).filter((row) => listed.has(row.id));

  const helpers = subagentsOf(rows, session).filter((row) => listed.has(row.id));

  return (
    <Reveal open={roster.length > 0}>
      <section className="crew" aria-label="Crew" data-open={open || undefined}>
        <Reveal open={open}>
          <div className="crew-drawer" data-scroll>
            {threads.length === 0 ? null : <h2 className="crew-heading">Threads</h2>}
            {threads.map((thread) => (
              <Fragment key={thread.id}>
                <DrawerRow row={thread} now={now} nested={false} />
                {subagentsOf(rows, thread.id).map((row) =>
                  listed.has(row.id) ? <DrawerRow key={row.id} row={row} now={now} nested /> : null,
                )}
              </Fragment>
            ))}
            {helpers.length === 0 ? null : <h2 className="crew-heading">Subagents</h2>}
            {helpers.map((row) => (
              <DrawerRow key={row.id} row={row} now={now} nested={false} />
            ))}
          </div>
        </Reveal>
        <Reveal open={!open && attention.length > 0}>
          <Attention rows={attention} now={now} />
        </Reveal>
        <Reveal open={!open && waiting.length > 0}>
          <Waiting rows={waiting} />
        </Reveal>
        <button
          type="button"
          className="crew-toggle pressable"
          aria-expanded={open}
          aria-label={open ? "Hide crew" : "Show crew"}
          onClick={() => setOpen((value) => !value)}
        >
          <DotGrid tone={open && waiting.length > 0 ? "working" : undefined} />
          <Tick value={roster.length} />
          <Icon name="chevronUp" size={12} className="crew-chevron" />
        </button>
      </section>
    </Reveal>
  );
};

const headlineOf = (body: string) =>
  (body.split("\n").find((line) => line.trim() !== "") ?? "")
    .replace(/^#+\s+/u, "")
    .replaceAll(/[*_`]+/gu, "");

export const CrewEvent = ({
  report,
  rows,
  arrived,
}: {
  report: Report;
  rows: Rows;
  arrived: boolean;
}) => {
  const [open, setOpen] = useState(false);

  const row = [...rows.values()].find((each) => each.id.startsWith(report.child));

  return (
    <div className="crew-event" data-tier={report.tier} data-arrived={arrived || undefined}>
      <button
        type="button"
        className="crew-event-line"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <DotGrid />
        <Icon name={report.tier === "subagent" ? "scout" : "thread"} size={13} />
        <span className="crew-event-name">{report.label}</span>
        <span className="crew-event-text">{headlineOf(report.body)}</span>
        <Icon name="chevronRight" size={12} className="crew-event-chevron" />
      </button>
      <Reveal open={open}>
        <div className="crew-event-body">
          <Markdown text={report.body} />
          {row === undefined ? null : (
            <Link
              to="/s/$sessionId"
              params={{ sessionId: row.id }}
              className="crew-event-open pressable"
            >
              Open {report.tier} <Icon name="arrowRight" size={12} />
            </Link>
          )}
        </div>
      </Reveal>
    </div>
  );
};
