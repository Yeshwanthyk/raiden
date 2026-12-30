import { Option } from "effect";
import { useEffect, useState } from "react";
import { feedTools } from "../protocol/client.ts";
import type { Automation } from "../protocol/automation.ts";
import { actionServer, draftField, objectArgs } from "../protocol/feed.ts";
import type { FeedSource, FeedTools } from "../protocol/feed.ts";
import { PAGE } from "./sessions.tsx";

type Tool = FeedTools[number];

const SEP = "\u0000";

const toolKey = (server: string, revision: string, name: string) =>
  [server, revision, name].join(SEP);

const keyOf = (tool: Tool) => toolKey(tool.server, tool.revision, tool.name);

const argsOf = (text: string, label: string) => {
  const parsed = objectArgs(text);

  if (Option.isNone(parsed)) {
    return { error: label + " must be a JSON object." } as const;
  }

  const json = JSON.stringify(parsed.value);

  return json.length > 8000 ? ({ error: label + " are too long." } as const) : ({ json } as const);
};

const errorOf = (check: ReturnType<typeof argsOf> | undefined) =>
  check && "error" in check ? check.error : undefined;

export const useFeed = (rule: Automation | undefined, enabled: boolean) => {
  const [tools, setTools] = useState<FeedTools>();
  const [loadError, setLoadError] = useState<string>();

  const [read, setRead] = useState(
    rule?.feed ? toolKey(rule.feed.server, rule.feed.revision, rule.feed.read) : "",
  );

  const [readArgs, setReadArgs] = useState(rule?.feed?.args ?? "{}");

  const [action, setAction] = useState(
    rule?.feed?.action
      ? toolKey(actionServer(rule.feed), rule.feed.action.revision, rule.feed.action.tool)
      : "",
  );

  const [actionArgs, setActionArgs] = useState(rule?.feed?.action?.args ?? "{}");
  const [field, setField] = useState(rule?.feed?.action?.field ?? "");
  const [consent, setConsent] = useState(false);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    let fresh = true;

    const load = async () => {
      try {
        const next = await feedTools(PAGE);

        if (fresh) {
          setTools(next);
          setLoadError(undefined);
        }
      } catch (error) {
        if (fresh) {
          setLoadError(String(error));
        }
      }
    };

    void load();

    return () => {
      fresh = false;
    };
  }, [enabled]);

  const readable = (tools ?? []).filter((tool) => tool.readable);
  const readTool = readable.find((tool) => keyOf(tool) === read);

  const actionTools = readTool ? (tools ?? []) : [];

  const actionTool = actionTools.find((tool) => keyOf(tool) === action);
  const readArgsCheck = readTool ? argsOf(readArgs, "Read arguments") : undefined;
  const actionArgsCheck = actionTool ? argsOf(actionArgs, "Action arguments") : undefined;
  const readArgsError = errorOf(readArgsCheck);
  const actionArgsError = errorOf(actionArgsCheck);

  const fieldError =
    actionTool && !draftField(field.trim(), actionTool.inputSchema)
      ? "Choose a top-level text content field supported by this tool, or leave it blank."
      : undefined;

  let problem: string | undefined;

  if (loadError) {
    problem = loadError;
  } else if (tools && read && !readTool) {
    problem = "Choose an available read-only MCP tool. Reopen the editor if permissions changed.";
  } else if (tools && action && !readTool) {
    problem = "Choose a readable MCP tool before adding an action.";
  } else if (tools && action && !actionTool) {
    problem = "Choose an available action tool, or prepare only.";
  } else {
    problem = readArgsError ?? actionArgsError ?? fieldError;
  }

  const kept =
    rule?.feed?.ignore && readTool?.server === rule.feed.server && readTool.name === rule.feed.read
      ? { ignore: rule.feed.ignore }
      : {};

  let source: FeedSource | undefined;

  if (readTool && readArgsCheck && "json" in readArgsCheck) {
    if (!action) {
      source = {
        server: readTool.server,
        revision: readTool.revision,
        read: readTool.name,
        args: readArgsCheck.json,
        ...kept,
      };
    } else if (actionTool && !fieldError && actionArgsCheck && "json" in actionArgsCheck) {
      const action = {
        tool: actionTool.name,
        revision: actionTool.revision,
        args: actionArgsCheck.json,
        field: field.trim(),
      };

      const server = actionTool.server;

      source = {
        server: readTool.server,
        revision: readTool.revision,
        read: readTool.name,
        args: readArgsCheck.json,
        ...kept,
        action: server === readTool.server ? action : { ...action, server },
      };
    }
  }

  const chooseRead = (value: string) => {
    setRead(value);

    setConsent(false);
  };

  const chooseAction = (value: string) => {
    setAction(value);
    setConsent(false);
  };

  return {
    tools,
    readable,
    readTool,
    read,
    chooseRead,
    readArgs,
    setReadArgs,
    readArgsError,
    actionTools,
    actionTool,
    action,
    chooseAction,
    actionArgs,
    setActionArgs,
    actionArgsError,
    field,
    setField,
    consent,
    setConsent,
    problem,
    source,
  };
};

const Hint = ({ label, tool }: { label: string; tool: Tool }) => (
  <>
    <p>
      {label} · {tool.description}
    </p>
    <details>
      <summary>{label} input schema hints</summary>
      <pre className="check-prompt">{JSON.stringify(tool.inputSchema, null, 2)}</pre>
    </details>
  </>
);

export const FeedFields = ({ feed }: { feed: ReturnType<typeof useFeed> }) => (
  <>
    {feed.tools === undefined && !feed.problem ? <p>Loading MCP tools…</p> : null}
    <label>
      MCP read tool · read only
      <select
        value={feed.readTool ? feed.read : ""}
        required
        onChange={(event) => feed.chooseRead(event.target.value)}
      >
        <option value="" disabled>
          Choose a readable MCP tool
        </option>
        {feed.readable.map((tool) => (
          <option key={keyOf(tool)} value={keyOf(tool)}>
            {tool.server} · {tool.name}
          </option>
        ))}
      </select>
    </label>
    {feed.tools && !feed.readable.length ? (
      <p>
        No read-only MCP tools are available. Connect a server with a read-only tool in Settings
        first.
      </p>
    ) : null}
    {feed.readTool ? <Hint label="Read" tool={feed.readTool} /> : null}
    <label>
      Read arguments · JSON object
      <textarea
        rows={4}
        maxLength={8000}
        spellCheck={false}
        value={feed.readArgs}
        onChange={(event) => feed.setReadArgs(event.target.value)}
      />
    </label>
    <label>
      Optional action tool · owner approval required
      <select
        value={feed.actionTool ? feed.action : ""}
        onChange={(event) => feed.chooseAction(event.target.value)}
      >
        <option value="">Prepare only · no action</option>
        {feed.actionTools.map((tool) => (
          <option key={keyOf(tool)} value={keyOf(tool)}>
            {tool.server} · {tool.name}
            {tool.readable ? " · read only" : ""}
          </option>
        ))}
      </select>
    </label>
    {feed.actionTool ? (
      <>
        <Hint label="Action" tool={feed.actionTool} />
        {feed.actionTool.server !== feed.readTool?.server ? (
          <p>
            This watch proposes sending content to {feed.actionTool.server}. Nothing is sent until
            you review and confirm the request in Desk.
          </p>
        ) : null}
        <label>
          Action arguments · JSON object
          <textarea
            rows={4}
            maxLength={8000}
            spellCheck={false}
            value={feed.actionArgs}
            onChange={(event) => feed.setActionArgs(event.target.value)}
          />
        </label>
        <label>
          Draft field
          <input
            maxLength={120}
            value={feed.field}
            placeholder="Content field (for example, body) · blank for fixed arguments"
            onChange={(event) => feed.setField(event.target.value)}
          />
        </label>
      </>
    ) : null}
    <label className="check-private">
      <input
        type="checkbox"
        checked={feed.consent}
        onChange={(event) => feed.setConsent(event.target.checked)}
      />{" "}
      I consent to sending changed MCP content to this model on unattended runs.
    </label>
    {feed.problem ? <p role="alert">{feed.problem}</p> : null}
  </>
);
