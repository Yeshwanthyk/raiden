import { useState } from "react";
import type { Line, Tool } from "../protocol/conversation.ts";
import { Icon, Spinner } from "./icon.tsx";

const COMMANDS = new Set(["shell", "container", "serve"]);

const TENSES = new Map<string, readonly [string, string]>([
  ["read", ["Reading", "Read"]],
  ["write", ["Writing", "Wrote"]],
  ["edit", ["Editing", "Edited"]],
  ["ls", ["Listing", "Listed"]],
  ["find", ["Finding", "Found"]],
  ["grep", ["Searching", "Searched"]],
  ["serve", ["Starting", "Started"]],
]);

const SHOWN = 40;

const phrase = (tool: Tool) => {
  const tense = TENSES.get(tool.name);

  if (tense === undefined) {
    return tool.running ? "Running" : "Ran";
  }

  return tense[tool.running ? 0 : 1];
};

const Output = ({ text, running }: { text: string; running: boolean }) => {
  const [all, setAll] = useState(false);

  const lines = text.split("\n");

  const cut = !all && lines.length > SHOWN + 2;

  const shown = running ? lines.slice(-SHOWN) : lines.slice(0, SHOWN);

  return (
    <>
      <pre>{cut ? shown.join("\n") : text}</pre>
      {lines.length > SHOWN + 2 ? (
        <button type="button" className="tool-more" onClick={() => setAll((value) => !value)}>
          {all ? "Show less" : `Show ${lines.length - SHOWN} more lines`}
        </button>
      ) : null}
    </>
  );
};

export const ToolRow = ({ line, tool }: { line: Line; tool: Tool }) => {
  const [open, setOpen] = useState(false);

  const command = COMMANDS.has(tool.name);

  const output = tool.output.replace(/^\n+/u, "").trimEnd();

  const failed = tool.failed || (tool.exit !== undefined && tool.exit !== 0);

  const shown = open || (tool.running && command);

  return (
    <div
      className="tool"
      data-tool={tool.name}
      data-running={tool.running || undefined}
      data-failed={failed || undefined}
    >
      <button
        type="button"
        className="tool-row"
        aria-expanded={output === "" ? undefined : shown}
        disabled={output === ""}
        onClick={() => setOpen((value) => !value)}
        title={line.text}
      >
        <span className="tool-mark">
          {tool.running ? <Spinner size={12} /> : <span className="dot" />}
        </span>
        <span className="verb">{phrase(tool)}</span>
        <span className={command ? "target mono" : "target"}>{line.text || tool.name}</span>
        <span className="trail">
          {tool.name === "container" || tool.name === "serve" ? (
            <span className="chip">container</span>
          ) : null}
          {tool.exit !== undefined && tool.exit !== 0 ? (
            <span className="tabular exit">exit {tool.exit}</span>
          ) : null}
          {output === "" ? null : <Icon name="chevronRight" size={12} className="chevron" />}
        </span>
      </button>
      {shown && output !== "" ? (
        <div className="tool-output">
          {command ? (
            <pre className="tool-input" data-prompt="true">
              {line.text}
            </pre>
          ) : null}
          <Output text={output} running={tool.running} />
        </div>
      ) : null}
    </div>
  );
};
