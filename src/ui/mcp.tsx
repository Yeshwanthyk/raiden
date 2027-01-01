import { Option, Schema } from "effect";
import { useEffect, useState } from "react";
import { answerMcp, mcpServers, saveMcpAccess } from "../protocol/client.ts";
import { McpAccess, McpAnswer } from "../protocol/mcp.ts";
import type { McpRequest, McpServer, McpServers } from "../protocol/mcp.ts";
import { Icon } from "./icon.tsx";
import { PAGE } from "./sessions.tsx";

const agentsOf = Schema.decodeUnknownSync(McpAccess.fields.agents);

const AGENTS = {
  all: "All sessions and subagents",
  main: "Main sessions only",
  none: "No agents",
} as const;

export const accessSummary = ({ agents, tools }: McpAccess, total: number) =>
  `${AGENTS[agents]} · ${tools === null ? "all tools" : `${tools.length} of ${total} tools`}`;

export const Permissions = ({
  server,
  run,
}: {
  server: McpServer;
  run: (request: Promise<McpServers>) => Promise<void>;
}) => {
  const [access, setAccess] = useState(server.access);

  if (!access) {
    return null;
  }

  const selected = access.tools;

  return (
    <details className="mcp-options">
      <summary>
        <strong>Access</strong>
        <span>{accessSummary(server.access ?? access, server.tools.length)}</span>
        <Icon name="chevronDown" size={14} />
      </summary>
      <form
        className="mcp-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void run(saveMcpAccess(PAGE, server.name, access));
        }}
      >
        <label>
          Agent access{" "}
          <span className="settings-select">
            <select
              className="state-button"
              value={access.agents}
              onChange={(event) => setAccess({ ...access, agents: agentsOf(event.target.value) })}
            >
              <option value="all">{AGENTS.all}</option>
              <option value="main">{AGENTS.main}</option>
              <option value="none">{AGENTS.none}</option>
            </select>
            <Icon name="chevronDown" size={11} />
          </span>
        </label>
        <label>
          <input
            type="checkbox"
            checked={access.external}
            onChange={(event) => setAccess({ ...access, external: event.target.checked })}
          />{" "}
          Share with clients of Raiden’s MCP server
        </label>
        <label>
          <input
            type="checkbox"
            checked={selected === null}
            onChange={(event) =>
              setAccess({
                ...access,
                tools: event.target.checked ? null : server.tools.map((tool) => tool.name),
              })
            }
          />{" "}
          Allow all current and future tools
        </label>
        <div className="mcp-tools">
          {server.tools.map((tool) => (
            <label key={tool.name} title={tool.description}>
              <input
                type="checkbox"
                checked={selected === null || selected.includes(tool.name)}
                onChange={(event) => {
                  const names = selected ?? server.tools.map((item) => item.name);
                  setAccess({
                    ...access,
                    tools: event.target.checked
                      ? [...names, tool.name]
                      : names.filter((name) => name !== tool.name),
                  });
                }}
              />{" "}
              {tool.name}
            </label>
          ))}
        </div>
        <button className="state-button pressable" type="submit">
          Save access
        </button>
      </form>
    </details>
  );
};

const formOf = Schema.decodeUnknownOption(
  Schema.Struct({
    required: Schema.optional(Schema.Array(Schema.String)),
    properties: Schema.Record(
      Schema.String,
      Schema.Struct({
        type: Schema.String,
        title: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
        enum: Schema.optional(Schema.Array(Schema.String)),
        oneOf: Schema.optional(
          Schema.Array(Schema.Struct({ const: Schema.String, title: Schema.String })),
        ),
        items: Schema.optional(
          Schema.Struct({
            enum: Schema.optional(Schema.Array(Schema.String)),
            anyOf: Schema.optional(
              Schema.Array(Schema.Struct({ const: Schema.String, title: Schema.String })),
            ),
          }),
        ),
      }),
    ),
  }),
);

const answerOf = Schema.decodeUnknownSync(McpAnswer);

const Review = ({ request, onDone }: { request: McpRequest; onDone: () => void }) => {
  const fields = Option.getOrUndefined(formOf(request.fields));
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  const decide = async (answer: McpAnswer) => {
    setBusy(true);

    try {
      await answerMcp(PAGE, answer);
      onDone();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mcp-review" role="dialog" aria-label="MCP request">
      <strong>
        {request.server} · {request.tool}
      </strong>
      <p>{request.message}</p>
      {request.url ? (
        <a href={request.url} target="_blank" rel="noopener noreferrer">
          Open {new URL(request.url).host} to review ↗
        </a>
      ) : (
        <p className="quiet">
          Only submit information you trust this server to receive. Never enter passwords or tokens.
        </p>
      )}
      <form
        className="mcp-stack"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);

          const content = Object.fromEntries(
            Object.entries(fields?.properties ?? {}).flatMap<
              [string, string | number | boolean | Array<string>]
            >(([key, field]) => {
              const raw = String(form.get(key) ?? "");

              if (field.type === "boolean") {
                return [[key, form.has(key)]];
              }

              if (raw === "") {
                return [];
              }

              if (field.type === "array") {
                return [[key, form.getAll(key).map(String)]];
              }

              return [
                [key, field.type === "number" || field.type === "integer" ? Number(raw) : raw],
              ];
            }),
          );

          void decide(answerOf({ id: request.id, action: "accept", ...(fields && { content }) }));
        }}
      >
        {Object.entries(fields?.properties ?? {}).map(([key, field]) => {
          const required = fields?.required?.includes(key) ?? false;

          const options =
            field.oneOf ??
            field.items?.anyOf ??
            (field.enum ?? field.items?.enum)?.map((value) => ({ const: value, title: value }));

          return (
            <label key={key} className="settings-field">
              {field.title ?? key}
              {field.description ? <span className="quiet">{field.description}</span> : null}
              {options ? (
                <select name={key} required={required} multiple={field.type === "array"}>
                  {field.type === "array" ? null : <option value="">Select…</option>}
                  {options.map((option) => (
                    <option key={option.const} value={option.const}>
                      {option.title}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  name={key}
                  required={required && field.type !== "boolean"}
                  autoComplete="off"
                  type={
                    field.type === "boolean"
                      ? "checkbox"
                      : field.type === "number" || field.type === "integer"
                        ? "number"
                        : "text"
                  }
                  step={field.type === "integer" ? 1 : "any"}
                />
              )}
            </label>
          );
        })}
        {error ? (
          <span role="alert">Couldn’t submit this request. It may have expired.</span>
        ) : null}
        <div className="settings-control mcp-actions">
          <button
            type="button"
            className="state-button"
            disabled={busy}
            onClick={() => void decide({ id: request.id, action: "decline" })}
          >
            Decline
          </button>
          <button
            type="submit"
            className="state-button"
            disabled={busy || (!fields && !request.url)}
          >
            {request.url ? "Continue" : "Submit"}
          </button>
        </div>
      </form>
    </div>
  );
};

export const McpRequests = () => {
  const [request, setRequest] = useState<McpRequest>();
  useEffect(() => {
    let generation = 0;

    const load = () => {
      const id = ++generation;
      void mcpServers(PAGE)
        .then((data) => {
          if (id === generation) {
            setRequest(data.requests?.[0]);
          }
        })
        .catch(() => undefined);
    };

    window.addEventListener("raiden-mcp", load);
    load();

    return () => {
      generation++;
      window.removeEventListener("raiden-mcp", load);
    };
  }, []);
  useEffect(() => {
    if (!request) {
      return;
    }

    const timer = setTimeout(
      () => setRequest(undefined),
      Math.max(0, request.expires - Date.now()),
    );

    return () => clearTimeout(timer);
  }, [request]);

  return request ? (
    <Review
      key={request.id}
      request={request}
      onDone={() => window.dispatchEvent(new Event("raiden-mcp"))}
    />
  ) : null;
};
