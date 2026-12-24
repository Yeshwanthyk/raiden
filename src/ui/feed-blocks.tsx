import { Link } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import type { FeedBlock } from "../protocol/feed.ts";
import { escapesChart } from "../protocol/visual.ts";
import { Icon, Spinner } from "./icon.tsx";
import { Markdown } from "./markdown.tsx";
import { useTheme } from "./theme.ts";
import { Frame, Viewer, VisualError } from "./visual.tsx";

type Artifact = ComponentProps<typeof Frame>["artifact"];

type BlockOf<K extends FeedBlock["kind"]> = Extract<FeedBlock, { kind: K }>;

export type DraftBinding = {
  readonly value: string;
  readonly editable: boolean;
  readonly field?: string | undefined;
  readonly onChange: (text: string) => void;
};

const LINK_URL = /^(?:https?:|mailto:)/iu;

const AVATAR_URL = /^(?:\/(?![/\\])|data:image\/(?:png|jpe?g|gif|webp);)/iu;

const STATUS_LABEL = {
  open: "Open",
  done: "Done",
  merged: "Merged",
  risk: "At risk",
  info: "Info",
} as const;

let vizRenderer: Promise<string> | undefined;

const rendererOf = () => {
  vizRenderer ??= import("../../vendor/viz/viz.js?raw").then((module) => module.default);

  return vizRenderer;
};

const linkTarget = (link: {
  readonly url?: string | undefined;
  readonly route?: string | undefined;
}) => {
  if (link.route?.startsWith("/") === true) {
    return link.route;
  }

  if (link.url !== undefined && LINK_URL.test(link.url)) {
    return link.url;
  }

  if (link.route !== undefined && LINK_URL.test(link.route)) {
    return link.route;
  }

  return undefined;
};

const RouteLink = ({
  route,
  className,
  title,
  children,
}: {
  route: string;
  className: string | undefined;
  title: string | undefined;
  children: ReactNode;
}) => {
  const cut = route.indexOf("?");
  const path = cut === -1 ? route : route.slice(0, cut);
  const params = new URLSearchParams(cut === -1 ? "" : route.slice(cut + 1));

  if (path.startsWith("/s/")) {
    const sessionId = decodeURIComponent(path.slice(3));

    return (
      <Link to="/s/$sessionId" params={{ sessionId }} className={className} title={title}>
        {children}
      </Link>
    );
  }

  if (path.startsWith("/b/")) {
    const boxId = decodeURIComponent(path.slice(3));

    return (
      <Link to="/b/$boxId" params={{ boxId }} className={className} title={title}>
        {children}
      </Link>
    );
  }

  if (path === "/automations") {
    return (
      <Link
        to="/automations"
        search={{
          id: params.get("id") ?? undefined,
          target: params.get("target") ?? undefined,
          run: params.get("run") ?? undefined,
          suggestion: params.get("suggestion") ?? undefined,
        }}
        className={className}
        title={title}
      >
        {children}
      </Link>
    );
  }

  if (path === "/desk") {
    return (
      <Link
        to="/desk"
        search={{ item: params.get("item") ?? undefined }}
        className={className}
        title={title}
      >
        {children}
      </Link>
    );
  }

  if (path === "/settings") {
    return (
      <Link to="/settings" className={className} title={title}>
        {children}
      </Link>
    );
  }

  return (
    <a href={route} className={className} title={title}>
      {children}
    </a>
  );
};

const BlockLink = ({
  to,
  className,
  children,
}: {
  to: string;
  className?: string | undefined;
  children: ReactNode;
}) => {
  if (to.startsWith("/")) {
    return (
      <RouteLink route={to} className={className} title={undefined}>
        {children}
      </RouteLink>
    );
  }

  if (LINK_URL.test(to)) {
    return (
      <a href={to} className={className} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  }

  return <span className={className}>{children}</span>;
};

const Avatar = ({ src }: { src: string }) => {
  if (AVATAR_URL.test(src)) {
    return <img className="feed-avatar" src={src} alt="" width={18} height={18} loading="lazy" />;
  }

  const initial = src.trim().slice(0, 1).toUpperCase();

  return (
    <span className="feed-avatar" aria-hidden="true">
      {initial}
    </span>
  );
};

const ContextBlock = ({ block }: { block: BlockOf<"context"> }) => {
  const target = linkTarget(block);

  const body = (
    <>
      <span>{block.label}</span>
      {target === undefined ? null : <Icon name="arrowRight" size={13} />}
    </>
  );

  return (
    <div className="feed-context">
      {target === undefined ? (
        <span className="feed-context-label">{body}</span>
      ) : (
        <BlockLink to={target} className="feed-context-link">
          {body}
        </BlockLink>
      )}
      {block.sublabel === undefined ? null : (
        <span className="feed-context-sub">{block.sublabel}</span>
      )}
    </div>
  );
};

const DiffBlock = ({ block }: { block: BlockOf<"diff"> }) => (
  <table className="feed-diff">
    <tbody>
      {block.rows.map((row, index) => (
        <tr key={index}>
          <th scope="row">{row.label}</th>
          <td>
            <div className="feed-diff-value">
              {row.from === undefined ? null : (
                <>
                  <span className="feed-diff-from">{row.from}</span>
                  <Icon name="arrowRight" size={12} />
                </>
              )}
              {row.avatar === undefined ? null : <Avatar src={row.avatar} />}
              <span className="feed-diff-to">{row.to}</span>
            </div>
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);

const ListBlock = ({ block }: { block: BlockOf<"list"> }) => {
  const base = useId();
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());

  const toggle = (index: number) =>
    setOpen((current) => {
      const next = new Set(current);

      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }

      return next;
    });

  return (
    <section className="feed-list-block">
      {block.heading === undefined ? null : <h4 className="feed-list-heading">{block.heading}</h4>}
      <ul className="feed-list">
        {block.items.map((item, index) => {
          const expanded = open.has(index);
          const detailId = `${base}-${index}`;
          const target = linkTarget(item);

          return (
            <li key={item.id ?? index} className="feed-list-item" data-status={item.status}>
              {item.status === undefined ? (
                <span className="feed-status-blank" aria-hidden="true" />
              ) : (
                <span
                  className="feed-status-dot"
                  data-status={item.status}
                  title={STATUS_LABEL[item.status]}
                >
                  <span className="sr-only">{STATUS_LABEL[item.status]}</span>
                </span>
              )}
              <div className="feed-list-main">
                {target === undefined ? (
                  <span>{item.title}</span>
                ) : (
                  <BlockLink to={target} className="feed-list-link">
                    {item.title}
                  </BlockLink>
                )}
              </div>
              {item.meta === undefined ? null : <span className="feed-list-meta">{item.meta}</span>}
              {item.detail === undefined ? null : (
                <button
                  type="button"
                  className="feed-list-toggle pressable"
                  aria-label={expanded ? "Hide details" : "Show details"}
                  aria-expanded={expanded}
                  aria-controls={detailId}
                  title={expanded ? "Hide details" : "Show details"}
                  onClick={() => toggle(index)}
                >
                  <Icon name="chevronDown" size={13} />
                </button>
              )}
              {item.detail === undefined ? null : (
                <div
                  className="feed-list-collapse"
                  id={detailId}
                  data-open={expanded || undefined}
                  aria-hidden={!expanded}
                  inert={!expanded}
                >
                  <div>
                    <p className="feed-list-detail">{item.detail}</p>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};

const MetricsBlock = ({ block }: { block: BlockOf<"metrics"> }) => (
  <dl className="feed-metrics">
    {block.items.map((item, index) => (
      <div key={index} className="feed-metric" data-tone={item.tone ?? "neutral"}>
        <dt>{item.label}</dt>
        <dd>{item.value}</dd>
      </div>
    ))}
  </dl>
);

const QuoteBlock = ({ block }: { block: BlockOf<"quote"> }) => (
  <blockquote className="feed-quote">
    <p>{block.text}</p>
    {block.author === undefined && block.meta === undefined ? null : (
      <footer>
        {block.author === undefined ? null : <cite>{block.author}</cite>}
        {block.meta === undefined ? null : <span>{block.meta}</span>}
      </footer>
    )}
  </blockquote>
);

const DraftBlock = ({
  block,
  draft,
}: {
  block: BlockOf<"draft">;
  draft: DraftBinding | undefined;
}) => {
  const binding =
    draft !== undefined &&
    (block.field === undefined || draft.field === undefined || block.field === draft.field)
      ? draft
      : undefined;

  const value = binding?.value ?? block.text;
  const editable = binding?.editable === true;
  const status = block.status ?? (editable ? "Draft, not posted" : undefined);
  const label = block.label ?? (block.field === undefined ? "Draft" : `Draft · ${block.field}`);
  const rows = Math.min(15, Math.max(3, Math.ceil(value.length / 62) + value.split("\n").length));

  return (
    <section className="feed-draft" data-editable={editable || undefined}>
      <header className="feed-draft-head">
        <span className="feed-draft-label">
          <Icon name="pencil" size={12} />
          {label}
        </span>
        {status === undefined ? null : <span className="feed-draft-tag">{status}</span>}
      </header>
      {editable && binding !== undefined ? (
        <textarea
          className="feed-draft-input"
          aria-label={
            block.label ?? (block.field === undefined ? "Draft" : `Draft · ${block.field}`)
          }
          rows={rows}
          maxLength={8000}
          spellCheck={true}
          value={value}
          onChange={(event) => binding.onChange(event.target.value)}
        />
      ) : (
        <p className="feed-draft-text">{value}</p>
      )}
    </section>
  );
};

const SummaryBlock = ({ block }: { block: BlockOf<"summary"> }) => (
  <div className="feed-summary">
    <Markdown text={block.text} images={false} />
  </div>
);

const VisualBlock = ({ block }: { block: BlockOf<"visual"> }) => {
  const { resolved } = useTheme();
  const [script, setScript] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [height, setHeight] = useState(block.format === "html" ? 240 : 0);
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (block.format !== "chart") {
      return;
    }

    let fresh = true;

    void (async () => {
      try {
        const value = await rendererOf();

        if (fresh) {
          setScript(value);
        }
      } catch (error_) {
        if (fresh) {
          setFailed(String(error_));
        }
      }
    })();

    return () => {
      fresh = false;
    };
  }, [block.format]);

  const artifact = useMemo<Artifact>(
    () =>
      block.format === "html"
        ? { kind: "html", theme: resolved, source: block.source }
        : { kind: "chart", script: script ?? "", source: block.source },
    [block.format, block.source, resolved, script],
  );

  const html = block.format === "html";
  const unsafe = !html && escapesChart(block.source);
  const ready = html || (script !== undefined && !unsafe);

  return (
    <figure className="feed-visual">
      <figcaption className="feed-visual-head">
        <Icon name={block.format === "chart" ? "chart" : "file"} size={12} />
        <span className="feed-visual-title">{block.title}</span>
        <span className="feed-spacer" />
        <button
          type="button"
          className="feed-visual-expand pressable"
          disabled={!ready}
          onClick={() => setOpen(true)}
        >
          <Icon name="expand" size={12} />
          Expand
        </button>
      </figcaption>
      {failed === undefined ? null : (
        <VisualError error={`Couldn’t load the chart renderer: ${failed}`} chart />
      )}
      {error === undefined ? null : <VisualError error={error} chart={block.format === "chart"} />}
      {unsafe ? <VisualError error="This chart contains unsafe markup." chart /> : null}
      {!ready && !unsafe && failed === undefined ? (
        <div className="feed-visual-loading">
          <Spinner size={12} />
          <span>Loading chart…</span>
        </div>
      ) : null}
      {ready ? (
        <div className="feed-visual-box" style={{ height: height === 0 ? undefined : height }}>
          <Frame
            artifact={artifact}
            frame="card"
            title={block.title}
            scripts={!html}
            onHeight={setHeight}
            onError={setError}
          />
        </div>
      ) : null}
      {open && ready ? (
        <Viewer
          title={block.title}
          artifact={artifact}
          scripts={!html}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </figure>
  );
};

const BlockView = ({ block, draft }: { block: FeedBlock; draft: DraftBinding | undefined }) => {
  switch (block.kind) {
    case "context":
      return <ContextBlock block={block} />;
    case "diff":
      return <DiffBlock block={block} />;
    case "list":
      return <ListBlock block={block} />;
    case "metrics":
      return <MetricsBlock block={block} />;
    case "quote":
      return <QuoteBlock block={block} />;
    case "draft":
      return <DraftBlock block={block} draft={draft} />;
    case "summary":
      return <SummaryBlock block={block} />;
    case "visual":
      return <VisualBlock block={block} />;
  }
};

export const FeedBlocks = ({
  blocks,
  draft,
}: {
  blocks: ReadonlyArray<FeedBlock>;
  draft?: DraftBinding | undefined;
}) => (
  <div className="feed-blocks">
    {blocks.map((block, index) => (
      <BlockView key={index} block={block} draft={draft} />
    ))}
  </div>
);
