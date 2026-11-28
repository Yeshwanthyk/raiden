import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "./icon.tsx";
import type { IconName } from "./icon.tsx";

const lineKind = (line: string, diff: boolean) => {
  if (!diff || line.startsWith("+++") || line.startsWith("---")) {
    return "default";
  }

  if (line.startsWith("@@")) {
    return "hunk";
  }

  if (line.startsWith("+")) {
    return "added";
  }

  return line.startsWith("-") ? "removed" : "default";
};

const CopyButton = ({ value }: { value: string }) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }

    const timer = setTimeout(() => setCopied(false), 1200);

    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <>
      <button
        type="button"
        className="icon-button pressable"
        aria-label="Copy"
        data-copied={copied ? "true" : undefined}
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => setCopied(true));
        }}
      >
        <span className="icon-swap" data-swapped={copied ? "true" : undefined}>
          <span className="icon-swap-a">
            <Icon name="copy" size={13} />
          </span>
          <span className="icon-swap-b">
            <Icon name="check" size={13} />
          </span>
        </span>
      </button>
      <span className="sr-only" role="status">
        {copied ? "Copied" : ""}
      </span>
    </>
  );
};

export const CodeBlock = ({
  code,
  title,
  icon,
  size = "default",
  tone = "default",
  lineNumbers = false,
  wrap: initialWrap = false,
  diff = false,
  collapseAfter,
  prompt = false,
  trailing,
}: {
  code: string;
  title?: ReactNode;
  icon?: IconName;
  size?: "default" | "sm";
  tone?: "default" | "destructive";
  lineNumbers?: boolean;
  wrap?: boolean;
  diff?: boolean;
  collapseAfter?: number;
  prompt?: boolean;
  trailing?: string;
}) => {
  const id = useId();
  const [wrap, setWrap] = useState(initialWrap);
  const [expanded, setExpanded] = useState(false);

  const lines = code.replace(/\n+$/u, "").split("\n");

  const cap = collapseAfter !== undefined && lines.length > collapseAfter + 2 ? collapseAfter : 0;

  const shown = cap > 0 && !expanded ? lines.slice(0, cap) : lines;

  return (
    <figure className="code-block" data-size={size} data-tone={tone}>
      {title === undefined ? (
        <span className="code-block-actions" data-floating>
          <CopyButton value={code} />
        </span>
      ) : (
        <figcaption className="code-block-head">
          <span className="code-block-title">
            {icon === undefined ? null : <Icon name={icon} size={13} />}
            <span>{title}</span>
          </span>
          {trailing === undefined ? null : (
            <span className="code-block-trailing tabular">{trailing}</span>
          )}
          <span className="code-block-actions">
            <button
              type="button"
              className="icon-button pressable"
              aria-label="Wrap lines"
              aria-pressed={wrap}
              onClick={() => setWrap((value) => !value)}
            >
              <Icon name="thread" size={13} />
            </button>
            <CopyButton value={code} />
          </span>
        </figcaption>
      )}
      <pre
        id={id}
        className="code-block-content"
        data-scrollbar="quiet"
        data-wrap={wrap}
        data-numbers={lineNumbers}
        data-prompt={prompt}
        dir="ltr"
        tabIndex={0}
      >
        <code>
          {shown.map((line, index) => (
            <span key={index} className="code-line" data-kind={lineKind(line, diff)}>
              {`${line}\n`}
            </span>
          ))}
        </code>
      </pre>
      {cap > 0 ? (
        <button
          type="button"
          className="code-block-more pressable"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((value) => !value)}
        >
          <Icon name="chevronDown" size={12} className="chevron" />
          {expanded ? "Show less" : `Show ${lines.length - cap} more lines`}
        </button>
      ) : null}
    </figure>
  );
};
