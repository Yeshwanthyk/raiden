import { useMemo, useState } from "react";
import { patchOf } from "../protocol/conversation.ts";
import type { Edited, Line, Tool } from "../protocol/conversation.ts";
import { DiffLines, DiffStat, patchFiles } from "./diff-lines.tsx";
import type { FileDiff } from "./diff-lines.tsx";
import { DotGrid, Icon } from "./icon.tsx";
import { Reveal } from "./motion.tsx";

const COMMANDS = new Set(["shell", "container", "serve"]);

const TENSES = new Map<string, readonly [string, string]>([
  ["read", ["Reading", "Read"]],
  ["write", ["Writing", "Wrote"]],
  ["edit", ["Editing", "Edited"]],
  ["ls", ["Listing", "Listed"]],
  ["find", ["Finding", "Found"]],
  ["grep", ["Searching", "Searched"]],
  ["serve", ["Starting", "Started"]],
  ["browse", ["Browsing", "Browsed"]],
  ["screenshot", ["Capturing", "Captured"]],
  ["html_render", ["Rendering", "Rendered"]],
  ["skill", ["Loading", "Loaded"]],
  ["subagent_spawn", ["Spawning", "Spawned"]],
  ["subagent_send", ["Messaging", "Messaged"]],
  ["subagent_status", ["Checking", "Checked"]],
  ["subagent_cancel", ["Cancelling", "Cancelled"]],
  ["subagent_settle", ["Settling", "Settled"]],
  ["box_create", ["Creating Box", "Created Box"]],
  ["box_exec", ["Running", "Ran"]],
  ["box_serve", ["Starting", "Started"]],
  ["box_fetch", ["Fetching", "Fetched"]],
  ["box_sql", ["Querying", "Queried"]],
  ["box_call", ["Calling", "Called"]],
  ["box_follow", ["Following", "Followed"]],
  ["box_unfollow", ["Unfollowing", "Unfollowed"]],
]);

const PATHS = new Set(["read", "write", "edit", "ls"]);

const READS = new Set(["read", "ls", "find", "grep"]);

const SHOWN = 40;

const CLIP = 72;

const SETUP = /^(?:(?:set|cd|export|source)\s(?:"[^"]*"|'[^']*'|[^;&|"'])*(?:&&|;|$)\s*)+/u;

const NOISE = /\s+(?:\d|&)?>{1,2}\s*(?:&\d|\/(?:tmp|dev)\/[^\s;&|)]+)/gu;

const briefLine = (line: string) => {
  const step = line.replace(SETUP, "");

  return (line.includes("<<") ? step : step.replaceAll(NOISE, "")).replace(/[\s;&|]+$/u, "");
};

const clip = (text: string) => `${text.slice(0, CLIP - 1).trimEnd()}…`;

export const briefOf = (command: string) => {
  const lines = command
    .replaceAll(/\\\n\s*/gu, "")
    .split("\n")
    .flatMap((line) => {
      const said = line.trim();

      return said === "" || said.startsWith("#") ? [] : [said];
    });

  const steps = lines.flatMap((line) => {
    const step = briefLine(line);

    return step === "" ? [] : [step];
  });

  const first = steps[0] ?? lines[0] ?? command.trim();

  if (first.length > CLIP) {
    return clip(first);
  }

  return steps.length > 1 ? `${first} …` : first;
};

const targetOf = (line: Line, tool: Tool) => {
  if (COMMANDS.has(tool.name)) {
    return briefOf(line.text);
  }

  if (PATHS.has(tool.name)) {
    return line.text.trim();
  }

  const flat = line.text.trim().replaceAll(/\s+/gu, " ");

  return flat.length > CLIP ? clip(flat) : flat;
};

const phrase = (tool: Tool) => {
  const tense = TENSES.get(tool.name);

  if (tense === undefined) {
    return tool.running ? "Running" : "Ran";
  }

  return tense[tool.running ? 0 : 1];
};

const Output = ({ text, fromEnd }: { text: string; fromEnd: boolean }) => {
  const [all, setAll] = useState(false);

  const lines = text.split("\n");

  const cut = !all && lines.length > SHOWN + 2;

  const shown = fromEnd ? lines.slice(-SHOWN) : lines.slice(0, SHOWN);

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

const EditStat = ({ files }: { files: ReadonlyArray<FileDiff> }) => (
  <DiffStat
    added={files.reduce((sum, file) => sum + file.added, 0)}
    removed={files.reduce((sum, file) => sum + file.removed, 0)}
  />
);

export const EditBody = ({ files }: { files: ReadonlyArray<FileDiff> }) => (
  <div className="tool-body">
    {files.map((file) => (
      <div key={file.path}>
        {files.length > 1 ? (
          <div className="diff-file-head mono" style={{ position: "static" }}>
            {file.path}
          </div>
        ) : null}
        <DiffLines file={file} limit={120} />
      </div>
    ))}
  </div>
);

const EMPTY: ReadonlyArray<FileDiff> = [];

export const editsOf = (path: string, tool: Edited) => {
  const patch = patchOf(tool);

  return patch === undefined ? EMPTY : patchFiles(path, patch);
};

const Mark = ({ running }: { running: boolean }) => (
  <span className="tool-mark">
    {running ? <DotGrid size={11} tone="working" /> : <span className="dot" />}
  </span>
);

const failedOf = (tool: Tool) => tool.failed || (tool.exit !== undefined && tool.exit !== 0);

const ToolRow = ({ line, tool, focused }: { line: Line; tool: Tool; focused?: boolean }) => {
  const [toggle, setToggle] = useState<boolean>();

  const open = toggle ?? focused ?? false;

  const command = COMMANDS.has(tool.name);

  const output = tool.output.replace(/^\n+/u, "").trimEnd();

  const brief = targetOf(line, tool);

  const named =
    command || brief === "" || TENSES.has(tool.name) ? brief : `${tool.name} · ${brief}`;

  const target = named || tool.name;

  const verb = phrase(tool);

  const shortened = brief !== line.text.trim();

  const failed = failedOf(tool);

  const exit = tool.exit !== undefined && tool.exit !== 0 ? `exit ${tool.exit}` : undefined;

  const failure = exit ?? (failed ? "failed" : undefined);

  const { name, output: raw, patch, running } = tool;

  const files = useMemo(
    () => editsOf(line.text, { name, output: raw, patch, failed, running }),
    [line.text, name, raw, patch, failed, running],
  );

  const expandable = output !== "" || shortened || files.length > 0;

  const tail =
    !open && (failed || (tool.running && command))
      ? output.slice(output.lastIndexOf("\n") + 1)
      : "";

  const action = open ? "Hide details" : "Show details";

  const label = [`${action}: ${verb} ${target}`, failure].filter(Boolean).join(", ");

  const full = command || shortened;

  return (
    <div
      className="tool"
      data-tool={tool.name}
      data-call={focused ? tool.call : undefined}
      data-running={tool.running || undefined}
      data-failed={failed || undefined}
    >
      <button
        type="button"
        className="tool-row"
        aria-expanded={expandable ? open : undefined}
        aria-label={expandable ? label : undefined}
        disabled={!expandable}
        onClick={() => setToggle(!open)}
        title={line.text}
      >
        <Mark running={tool.running} />
        <span className="verb">{verb}</span>
        <span className={command ? "target mono" : "target"}>{target}</span>
        <span className="trail">
          {files.length === 0 ? null : <EditStat files={files} />}
          {failure === undefined ? null : <span className="tabular exit">{failure}</span>}
          {expandable ? <Icon name="chevronRight" size={12} className="chevron" /> : null}
        </span>
      </button>
      {tail === "" ? null : <p className="tool-tail">{tail}</p>}
      {open && files.length > 0 ? <EditBody files={files} /> : null}
      {open && expandable && files.length === 0 ? (
        <div className="tool-output">
          {tool.name === "container" || tool.name === "serve" ? (
            <span className="tool-runtime">Container</span>
          ) : null}
          {full ? (
            <pre className="tool-input" data-prompt={command || undefined}>
              {line.text}
            </pre>
          ) : null}
          {output === "" ? null : <Output text={output} fromEnd={tool.running || failed} />}
        </div>
      ) : null}
    </div>
  );
};

type Call = { readonly line: Line; readonly tool: Tool };

const counted = (count: number, one: string, many: string) =>
  count === 0 ? [] : [`${count} ${count === 1 ? one : many}`];

const exploredOf = (calls: ReadonlyArray<Call>) => {
  const times = (...names: ReadonlyArray<string>) =>
    calls.filter(({ tool }) => names.includes(tool.name)).length;

  return [
    ...counted(times("read"), "file", "files"),
    ...counted(times("grep", "find"), "search", "searches"),
    ...counted(times("ls"), "listing", "listings"),
  ].join(", ");
};

const ExploreGroup = ({ calls }: { calls: ReadonlyArray<Call> }) => {
  const [open, setOpen] = useState(false);

  const running = calls.some(({ tool }) => tool.running);

  const verb = running ? "Exploring" : "Explored";

  const target = exploredOf(calls);

  const action = open ? "Hide details" : "Show details";

  return (
    <div className="tool group-row" data-tool="explore" data-running={running || undefined}>
      <button
        type="button"
        className="tool-row"
        aria-expanded={open}
        aria-label={`${action}: ${verb} ${target}`}
        onClick={() => setOpen((value) => !value)}
      >
        <Mark running={running} />
        <span className="verb">{verb}</span>
        <span className="target">{target}</span>
        <span className="trail">
          <Icon name="chevronRight" size={12} className="chevron" />
        </span>
      </button>
      <Reveal open={open}>
        <div className="group-children">
          {calls.map(({ line, tool }) => (
            <ToolRow key={tool.call} line={line} tool={tool} />
          ))}
        </div>
      </Reveal>
    </div>
  );
};

const runsOf = (lines: ReadonlyArray<Line>) => {
  const runs: Array<{ readonly folds: boolean; readonly calls: Array<Call> }> = [];

  for (const line of lines) {
    const { tool } = line;

    if (tool !== undefined) {
      const folds = READS.has(tool.name) && !failedOf(tool);

      const last = runs.at(-1);

      if (folds && last?.folds === true) {
        last.calls.push({ line, tool });
      } else {
        runs.push({ folds, calls: [{ line, tool }] });
      }
    }
  }

  return runs;
};

export const WorkRows = ({
  lines,
  call,
}: {
  lines: ReadonlyArray<Line>;
  call?: string | undefined;
}) =>
  runsOf(lines).map(({ calls }) => {
    const [first, ...rest] = calls;

    if (first === undefined) {
      return null;
    }

    return rest.length === 0 || calls.some(({ tool }) => tool.call === call) ? (
      calls.map(({ line, tool }) => (
        <ToolRow key={tool.call} line={line} tool={tool} focused={tool.call === call} />
      ))
    ) : (
      <ExploreGroup key={first.tool.call} calls={calls} />
    );
  });
