import { Option, Schema } from "effect";
import { safeUrl } from "../mcp/client.ts";
import type { Interaction } from "../mcp/client.ts";
import { McpAnswer, JsonSchemaObject } from "../protocol/mcp.ts";
import type { McpRequest } from "../protocol/mcp.ts";
import type { ElicitResult } from "@modelcontextprotocol/client";

const answerOf = Schema.decodeUnknownOption(Schema.fromJsonString(McpAnswer));

export const requests = (notify: () => void) => {
  const open = new Map<string, { request: McpRequest; finish: (answer: ElicitResult) => void }>();

  const prompt = (server: string, tool: string) => {
    const ask: Interaction["ask"] = async (params) => {
      if (open.size >= 16) {
        return { action: "cancel" };
      }

      const id = crypto.randomUUID();

      const fields =
        params.mode === "url"
          ? { url: params.url }
          : { fields: Schema.decodeUnknownSync(JsonSchemaObject)(params.requestedSchema) };

      if (fields.url && !safeUrl(new URL(fields.url))) {
        return { action: "decline" };
      }

      const request = {
        id,
        tool,
        server,
        expires: Date.now() + 90_000,
        message: params.message,
        ...fields,
      };

      const answer = Promise.withResolvers<ElicitResult>();

      const finish = (result: ElicitResult) => {
        if (!open.delete(id)) {
          return;
        }

        answer.resolve(result);
        notify();
      };

      open.set(id, { request, finish });
      const timer = setTimeout(() => finish({ action: "cancel" }), 90_000);
      notify();

      try {
        return await answer.promise;
      } finally {
        clearTimeout(timer);
      }
    };

    return ask;
  };

  return {
    prompt,
    list: () => Array.from(open.values(), (entry) => entry.request),
    cancel: (name: string) => {
      for (const entry of open.values()) {
        if (entry.request.server === name) {
          entry.finish({ action: "cancel" });
        }
      }
    },
    answer: (text: string) => {
      const decoded = answerOf(text);

      if (Option.isNone(decoded)) {
        return false;
      }

      const { id, action, content } = decoded.value;
      const entry = open.get(id);

      if (!entry || entry.request.expires < Date.now()) {
        return false;
      }

      if (action === "accept" && content) {
        const values: NonNullable<ElicitResult["content"]> = {};

        for (const [key, value] of Object.entries(content)) {
          values[key] = Schema.is(Schema.Array(Schema.String))(value) ? Array.from(value) : value;
        }

        entry.finish({ action, content: values });
      } else {
        entry.finish({ action });
      }

      return true;
    },
  };
};
