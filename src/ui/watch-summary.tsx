import { Option, Predicate } from "effect";
import { actionServer, objectArgs } from "../protocol/feed.ts";
import type { FeedSource } from "../protocol/feed.ts";
import { Icon } from "./icon.tsx";
import "./watch-summary.css";

const names = new Map([
  ["gmail", "Gmail"],
  ["github", "GitHub"],
]);

export const labelOf = (name: string) => {
  const words = name.replaceAll(/[_-]+/gu, " ").trim();

  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
};

export const appName = (server: string) => names.get(server) ?? labelOf(server);

export const AppMark = ({ server }: { server: string }) => (
  <i aria-hidden="true" className="watch-mark" data-app={server}>
    {server === "gmail" ? (
      <svg viewBox="0 0 20 16" fill="none" stroke="currentColor" strokeWidth="1.6">
        <rect x="1" y="1" width="18" height="14" rx="3" />
        <path d="m2 3 8 6 8-6" />
      </svg>
    ) : (
      server.slice(0, 1).toUpperCase()
    )}
  </i>
);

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
            : "Desk brief"}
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
          {action ? "Requires your approval in Desk" : "For your review in Desk"}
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
