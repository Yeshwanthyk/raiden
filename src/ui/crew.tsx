import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Row } from "../protocol/home.ts";
import { crewOf, displayName, subagentsOf, threadsOf } from "../protocol/list.ts";
import type { Rows } from "../protocol/list.ts";
import { reportsIn } from "../protocol/report.ts";
import { Ui } from "../session/state.ts";
import { TierBadge } from "./captain.tsx";
import { DotGrid, Icon } from "./icon.tsx";
import type { IconName } from "./icon.tsx";
import { markOf, slotOf, StatusMark } from "./layout.tsx";
import { Markdown } from "./markdown.tsx";
import { Reveal, Tick } from "./motion.tsx";
import { markSeen } from "./sessions.tsx";
import { briefOf } from "./tools.tsx";

const RECENT = 24 * 60 * 60 * 1000;

const REPORT = /^\[(captain|thread|subagent) ([\s\S]+?) \(([^()\s]{1,10})\)\]\n([\s\S]*)$/u;

export type Report = {
  readonly tier: string;
  readonly label: string;
  readonly child: string;
  readonly body: string;
  readonly state?: string | undefined;
};

export const reportOf = (text: string) => {
  const [, tier, label, child, body] = REPORT.exec(text) ?? [];

  if (tier === undefined || label === undefined || child === undefined || body === undefined) {
    return undefined;
  }

  const report: Report = { tier, label, child, body };

  return report;
};

export const childReports = (text: string) => {
  const found: ReadonlyArray<Report> = reportsIn(text);

  const [first, ...rest] = found;

  const only: Report = reportOf(text) ?? {
    tier: "thread",
    label: "Report",
    child: "",
    body: text,
  };

  return [first ?? only, ...rest];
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
      mark === "waiting" ||
      now - row.updated < RECENT
    );
  });

const needs = (row: Row, now: number) => {
  const mark = markOf(row, false, now);

  if (mark === "unseen") {
    return "finished";
  }

  if (mark === "waiting") {
    return "needs you";
  }

  if (mark !== "failed" || now - row.updated > RECENT) {
    return undefined;
  }

  return Ui.guards.error(row.ui) && (row.ui.cause === "sign_in" || row.ui.cause === "blocked")
    ? "needs you"
    : "failed";
};

export const CrewLink = ({ row }: { row: Row }) => (
  <Link to="/s/$sessionId" params={{ sessionId: row.id }} className="crew-link">
    {displayName(row)}
  </Link>
);

const SHORT_LABEL = 40;

const shortLabel = (text: string) =>
  text.length > SHORT_LABEL ? `${text.slice(0, SHORT_LABEL - 1).trimEnd()}…` : text;

type Lead = {
  readonly tone: "signal" | "working" | undefined;
  readonly row: Row | undefined;
  readonly before: string;
  readonly after: string;
};

const counted = (count: number, label: string) => (count > 0 ? [`${count} ${label}`] : []);

export const leadOf = (roster: ReadonlyArray<Row>, waits: boolean, now: number) => {
  const asking = roster.filter((row) => needs(row, now) !== undefined);

  const active = roster.filter((row) => markOf(row, false, now) === "working");

  const [only, ...more] = asking.length > 0 ? asking : active;

  if (only === undefined) {
    return undefined;
  }

  const row = more.length === 0 ? only : undefined;

  const lead: Lead =
    asking.length > 0
      ? {
          tone: "signal",
          row,
          before: "",
          after:
            row === undefined
              ? [
                  ...["finished", "needs you", "failed"].flatMap((label) =>
                    counted(asking.filter((each) => needs(each, now) === label).length, label),
                  ),
                  ...counted(active.length, "active"),
                ].join(" · ")
              : (needs(row, now) ?? ""),
        }
      : waits
        ? {
            tone: "working",
            row,
            before: "Waiting on",
            after: row === undefined ? `${active.length} active` : "",
          }
        : { tone: undefined, row: undefined, before: "", after: `${active.length} active` };

  return lead;
};

const LeadText = ({ lead }: { lead: Lead }) => (
  <>
    {lead.tone === undefined ? null : <DotGrid tone={lead.tone} />}
    {lead.before === "" ? null : <span className="crew-before">{lead.before}</span>}
    {lead.row === undefined ? null : (
      <span className="crew-name">{shortLabel(displayName(lead.row))}</span>
    )}
    {lead.after === "" ? null : <span className="crew-after">{lead.after}</span>}
  </>
);

export const doingOf = (row: Row, now: number) => {
  const full = slotOf(row, now);

  return Ui.guards.running_command(row.ui)
    ? { brief: briefOf(full), full }
    : { brief: full, full: Ui.guards.error(row.ui) ? row.ui.detail : full };
};

const DrawerRow = ({ row, now, nested }: { row: Row; now: number; nested: boolean }) => {
  const mark = markOf(row, false, now);

  const doing = doingOf(row, now);

  return (
    <Link
      to="/s/$sessionId"
      params={{ sessionId: row.id }}
      className="crew-row pressable"
      data-nested={nested || undefined}
      data-crew={row.id}
      data-mark={mark}
    >
      <StatusMark mark={mark} />
      <span className="crew-row-title">{displayName(row)}</span>
      <TierBadge kind={row.kind} />
      <span className="crew-row-slot tabular" title={doing.full}>
        {doing.brief}
      </span>
    </Link>
  );
};

export const CrewBar = ({
  rows,
  session,
  waits,
  now,
}: {
  rows: Rows;
  session: string;
  waits: boolean;
  now: number;
}) => {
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

  const lead = open ? undefined : leadOf(roster, waits, now);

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
        <div className="crew-pill" data-tone={lead?.tone}>
          {lead?.row === undefined ? null : (
            <Link
              to="/s/$sessionId"
              params={{ sessionId: lead.row.id }}
              className="crew-lead pressable"
            >
              <LeadText lead={lead} />
            </Link>
          )}
          <button
            type="button"
            className="crew-toggle pressable"
            aria-expanded={open}
            aria-label={open ? "Hide crew" : `Show crew, ${roster.length}`}
            onClick={() => setOpen((value) => !value)}
          >
            {lead === undefined ? (
              <>
                <Tick value={roster.length} />
                <span>{roster.length === 1 ? "agent" : "agents"}</span>
              </>
            ) : lead.row === undefined ? (
              <LeadText lead={lead} />
            ) : roster.length === 1 ? null : (
              <Tick value={roster.length} />
            )}
            <Icon name="chevronUp" size={12} className="crew-chevron" />
          </button>
        </div>
      </section>
    </Reveal>
  );
};

const EMPHASIS = /(?<![\p{L}\p{N}_])(_+)(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}_])/gu;

export const headlineOf = (body: string) =>
  (body.split("\n").find((line) => line.trim() !== "") ?? "")
    .replace(/^#+\s+/u, "")
    .replaceAll(/[*`]+/gu, "")
    .replaceAll(EMPHASIS, "$2");

const EventLine = ({
  icon,
  name,
  brief,
  arrived,
  tier,
  children,
}: {
  icon: IconName;
  name: string;
  brief: string;
  arrived: boolean;
  tier?: string;
  children: ReactNode;
}) => {
  const [open, setOpen] = useState(false);

  return (
    <div className="crew-event" data-tier={tier} data-arrived={arrived || undefined}>
      <button
        type="button"
        className="crew-event-line"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <DotGrid />
        <Icon name={icon} size={13} />
        <span className="crew-event-name">{name}</span>
        <span className="crew-event-text">{brief}</span>
        <Icon name="chevronRight" size={12} className="crew-event-chevron" />
      </button>
      <Reveal open={open}>
        <div className="crew-event-body">{children}</div>
      </Reveal>
    </div>
  );
};

export const CrewEvent = ({
  report,
  rows,
  arrived,
}: {
  report: Report;
  rows: Rows;
  arrived: boolean;
}) => {
  const row =
    report.child === ""
      ? undefined
      : [...rows.values()].find((each) => each.id.startsWith(report.child));

  const brief = [report.state ?? "", headlineOf(report.body)].filter((part) => part !== "");

  return (
    <EventLine
      icon={report.tier === "subagent" ? "scout" : "thread"}
      name={report.label}
      brief={brief.join(" · ")}
      arrived={arrived}
      tier={report.tier}
    >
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
    </EventLine>
  );
};

const BOX_LINE = /^- (.+? · \S+) (.*)$/u;

export const BoxEvents = ({ text, arrived }: { text: string; arrived: boolean }) => {
  const read = text.split("\n").flatMap((line) => {
    const [, name, data] = BOX_LINE.exec(line) ?? [];

    return name === undefined || data === undefined ? [] : [{ name, data }];
  });

  const events = read.length === 0 ? [{ name: "Box event", data: text }] : read;

  const last = events.at(-1);

  return (
    <EventLine
      icon="box"
      name={events.length === 1 && last !== undefined ? last.name : `${events.length} Box events`}
      brief={events.length === 1 ? (last?.data ?? "") : `latest ${last?.name ?? ""}`}
      arrived={arrived}
    >
      <pre className="crew-event-data">
        {events.map(({ name, data }) => `${name} ${data}`).join("\n")}
      </pre>
    </EventLine>
  );
};
