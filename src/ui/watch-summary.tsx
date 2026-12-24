import { Option, Predicate } from "effect";
import type { ReactNode } from "react";
import { actionServer, objectArgs } from "../protocol/feed.ts";
import type { FeedSource } from "../protocol/feed.ts";
import { Icon } from "./icon.tsx";
import "./watch-summary.css";

type AppId = "gmail" | "linear" | "slack" | "github" | "notion" | "calendar" | "raiden";

const apps = new Map<string, { id: AppId; name: string }>([
  ["gmail", { id: "gmail", name: "Gmail" }],
  ["linear", { id: "linear", name: "Linear" }],
  ["slack", { id: "slack", name: "Slack" }],
  ["github", { id: "github", name: "GitHub" }],
  ["notion", { id: "notion", name: "Notion" }],
  ["calendar", { id: "calendar", name: "Calendar" }],
  ["gcal", { id: "calendar", name: "Calendar" }],
  ["google-calendar", { id: "calendar", name: "Calendar" }],
  ["raiden", { id: "raiden", name: "Raiden" }],
]);

const normalize = (server: string) => server.trim().toLowerCase().replaceAll("_", "-");

const appOf = (server: string) => apps.get(normalize(server));

const icons: Record<AppId, ReactNode> = {
  gmail: (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="2.5" y="4.5" width="15" height="11" rx="2.5" />
      <path d="m3.5 6.5 6.5 5 6.5-5" />
    </svg>
  ),
  linear: (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    >
      <circle cx="10" cy="10" r="6.75" />
      <path d="M5.2 11.4 11.4 5.2M6.2 14.1 14.1 6.2M8.6 15.9 15.9 8.6" />
    </svg>
  ),
  slack: (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <path d="M7.5 3.5v5M12.5 11.5v5M3.5 12.5h5M11.5 7.5h5" />
      <path d="M10 3.5h1.5M8.5 16.5H10M3.5 8.5V10M16.5 10V8.5" strokeWidth="1.7" />
    </svg>
  ),
  github: (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.7 1.25 3.35.96.1-.75.4-1.25.72-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.26.45-2.29 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .96-.31 3.15 1.18a10.9 10.9 0 0 1 2.87-.39c.97 0 1.95.13 2.87.39 2.19-1.49 3.15-1.18 3.15-1.18.62 1.59.23 2.76.11 3.05.73.8 1.18 1.83 1.18 3.09 0 4.41-2.69 5.38-5.25 5.67.41.35.78 1.05.78 2.12 0 1.53-.01 2.76-.01 3.14 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  ),
  notion: (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="3" width="14" height="14" rx="2.5" />
      <path d="M7.2 13.5V6.5l5.6 7V6.5" />
    </svg>
  ),
  calendar: (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4.5" width="14" height="12" rx="2.5" />
      <path d="M3 8.5h14M7 3v3M13 3v3" />
      <path d="M7 11.5h2M11 11.5h2M7 14h2" />
    </svg>
  ),
  raiden: (
    <svg viewBox="0 0 20 20" fill="currentColor">
      <path d="M11.4 2.4 4.8 11h4.6l-.8 6.6L15.2 9h-4.7l.9-6.6Z" />
    </svg>
  ),
};

export const labelOf = (name: string) => {
  const words = name.replaceAll(/[_-]+/gu, " ").trim();

  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
};

export const appName = (server: string) => appOf(server)?.name ?? labelOf(server);

export const AppMark = ({ server }: { server: string }) => {
  const app = appOf(server);
  const initial = appName(server).slice(0, 1).toUpperCase();

  return (
    <i aria-hidden="true" className="watch-mark" data-app={app?.id ?? normalize(server)}>
      {app ? icons[app.id] : initial || "?"}
    </i>
  );
};

export const WatchSummary = ({
  source,
  access,
  creator,
  editor,
}: {
  source: FeedSource;
  access: string;
  creator: string;
  editor: string;
}) => {
  const { server, action } = source;
  const destination = actionServer(source);
  const fields = action ? objectArgs(action.args) : Option.none();

  const rows = Option.isSome(fields)
    ? Object.entries(fields.value).flatMap(([key, value]) =>
        key !== action?.field && Predicate.isString(value) && value.trim() ? [{ key, value }] : [],
      )
    : [];

  return (
    <section className="watch-summary" aria-label="Watch settings">
      <header>
        <AppMark server={server} />
        <strong>{appName(server)}</strong>
        <Icon name="arrowRight" size={15} />
        {destination !== server ? <AppMark server={destination} /> : null}
        <strong>
          {action
            ? (destination !== server ? appName(destination) + " · " : "") + labelOf(action.tool)
            : "Feed update"}
        </strong>
      </header>
      {rows.length ? (
        <dl>
          {rows.slice(0, 4).map(({ key, value }) => (
            <div key={key}>
              <dt>{labelOf(key)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <footer>
        <span>
          <Icon name="inbox" size={15} />
          {action ? "Requires your approval in Feed" : "For your review in Feed"}
        </span>
        <details>
          <summary>MCP details</summary>
          <div>
            <span>
              {access} · Created by {creator} · Last edited by {editor}
            </span>
            {source.audience ? <span>Requires MCP access for subagents</span> : null}
            <b>Read</b>
            <code>
              {server} · {source.read}
            </code>
            <pre>{source.args}</pre>
            {action ? (
              <>
                <b>Action</b>
                <code>
                  {destination} · {action.tool}
                </code>
                <pre>{action.args}</pre>
                <span>{action.field ? "Draft field · " + action.field : "Fixed arguments"}</span>
              </>
            ) : null}
          </div>
        </details>
      </footer>
    </section>
  );
};
