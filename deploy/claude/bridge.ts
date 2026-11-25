import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { claudeCodeApi } from "@tembo-io/pi-durable-cc";
import type { ClaudeCodeApiOptions } from "@tembo-io/pi-durable-cc";
import { Option, Schema } from "effect";
import {
  CLAUDE_MODELS,
  ClaudeRequest,
  failedAnswer,
  wireOf,
} from "../../src/providers/claude/wire.ts";
import type { ClaudeEvent } from "../../src/providers/claude/wire.ts";
import { CHARGED, openGuard } from "./guard.ts";

const IDLE_MS = 10 * 60_000;

const requestOf = Schema.decodeUnknownOption(Schema.fromJsonString(ClaudeRequest));

const refuse = (res: ServerResponse, status: number, reason: string) => {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(reason);
};

export const openBridge = (settings: Pick<ClaudeCodeApiOptions, "executable" | "env">) => {
  const guard = openGuard();

  const api = claudeCodeApi({
    ...settings,
    idleTimeoutMs: IDLE_MS,
    clientApp: "raiden/1.0",
    inheritEnv: false,
    queryOptions: { spawnClaudeCodeProcess: guard.start },
  });

  const stream = async (req: IncomingMessage, res: ServerResponse) => {
    const abort = new AbortController();

    res.on("close", () => {
      if (!res.writableFinished) {
        abort.abort();
      }
    });

    const request = requestOf(await text(req));

    if (Option.isNone(request)) {
      refuse(res, 400, "The Claude bridge could not read the request.");

      return;
    }

    const { context, options } = request.value;

    const model = CLAUDE_MODELS.find((each) => each.id === request.value.model.id);

    if (model === undefined) {
      refuse(res, 400, "The Claude bridge has no such model.");

      return;
    }

    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.flushHeaders();

    const send = async (event: ClaudeEvent) => {
      if (!res.write(`${JSON.stringify(event)}\n`)) {
        await once(res, "drain", { signal: abort.signal });
      }
    };

    if (guard.charging(options.apiKey)) {
      await send(failedAnswer(model, "error", CHARGED));
      res.end();

      return;
    }

    const answer = api.streamSimple(model, normalizeContext(context), {
      ...options,
      signal: abort.signal,
    } satisfies SimpleStreamOptions);

    for await (const event of answer) {
      await send(
        event.type === "error" && guard.charging(options.apiKey)
          ? failedAnswer(model, "error", CHARGED)
          : wireOf(event),
      );
    }

    res.end();
  };

  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      refuse(res, 200, "ok");

      return;
    }

    if (req.method !== "POST" || req.url !== "/stream") {
      refuse(res, 404, "Not found.");

      return;
    }

    stream(req, res).catch(() => {
      res.destroy();
    });
  });

  return {
    server,
    close: async () => {
      server.close();
      server.closeAllConnections();
      await api.close();
    },
  };
};
