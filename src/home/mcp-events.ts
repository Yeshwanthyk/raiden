import { sha256 } from "../core/sha256.ts";
import type { Client } from "@modelcontextprotocol/client";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/client/validators/cf-worker";
import {
  EVENTS_POLL_METHOD,
  EVENTS_SUBSCRIBE_METHOD,
  EVENTS_UNSUBSCRIBE_METHOD,
  PollEventsRequestParamsSchema,
  PollEventsResultSchema,
  SubscribeEventsRequestParamsSchema,
  SubscribeEventsResultSchema,
  UnsubscribeEventsRequestParamsSchema,
  UnsubscribeEventsResultSchema,
} from "@modelcontextprotocol/core/ext/events";
import type { EventDescriptor } from "@modelcontextprotocol/core/ext/events";
import { Option, Schema } from "effect";
import { MAX_BYTES, TIMEOUT_MS, reflected, safeUrl } from "../mcp/client.ts";
import type { Automation } from "../protocol/automation.ts";
import { objectArgs } from "../protocol/feed.ts";
import type { JsonSchemaObject } from "../protocol/mcp.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import type { McpVault } from "./mcp-auth.ts";
import { eventRequest, feedTools } from "./mcp.ts";
import type { McpStore } from "./mcp.ts";

const EXECUTOR_EVENT = "executor.app_event";
const MAX_EVENTS = 50;
const options = { timeout: TIMEOUT_MS };
const validator = new CfWorkerJsonSchemaValidator();

const exactExecutorSelector = Schema.is(
  Schema.Struct({
    app: Schema.String.check(Schema.isPattern(/\S/u)),
    event: Schema.String.check(Schema.isPattern(/\S/u)),
  }),
);

type Selector = { name: string; arguments: JsonSchemaObject };

const catalog = (events: Array<EventDescriptor>) => {
  if (
    new Set(events.map((event) => event.name)).size !== events.length ||
    new TextEncoder().encode(JSON.stringify(events)).byteLength > MAX_BYTES
  ) {
    throw new Error("Invalid event catalog.");
  }

  return events;
};

export const openMcpEvents = (network: Fetch, store: McpStore, vault: McpVault) => {
  const list = async (server: string) => {
    const check = () => {
      if (store.config(server).access.agents === "none") {
        throw new Error("MCP event access is disabled.");
      }
    };

    check();

    const events = await eventRequest(network, store, vault, server, async (_, extension) => {
      check();

      return catalog((await extension.list()).events);
    });

    check();

    return events;
  };

  const withEvent = async <T>(
    rule: Automation,
    delivery: "poll" | "webhook",
    run: (client: Client, selector: Selector, descriptor: EventDescriptor) => Promise<T>,
    pin?: (digest: string) => void,
  ) => {
    const source = rule.feed;
    const event = rule.when?.event;

    if (!source || event?.delivery !== delivery) {
      throw new Error("This rule has no matching MCP event source.");
    }

    const args = objectArgs(event.args);

    if (Option.isNone(args)) {
      throw new Error("Use JSON object arguments for the event.");
    }

    const selector = { name: event.name, arguments: args.value };

    if (selector.name === EXECUTOR_EVENT && !exactExecutorSelector(selector.arguments)) {
      throw new Error("Choose a specific Executor app and event.");
    }

    const checkSource = () => {
      if (
        !feedTools(store, vault, { source }).some(
          (tool) => tool.name === source.read && tool.readable && tool.revision === source.revision,
        )
      ) {
        throw new Error("The readable MCP source or its permissions changed.");
      }
    };

    checkSource();

    const result = await eventRequest(
      network,
      store,
      vault,
      source.server,
      async (client, extension) => {
        checkSource();

        const descriptor = catalog((await extension.list()).events).find(
          (type) => type.name === selector.name && type.delivery.includes(delivery),
        );

        if (!descriptor) {
          throw new Error("The MCP server does not advertise this event and delivery mode.");
        }

        if (!validator.getValidator(descriptor.inputSchema)(selector.arguments).valid) {
          throw new Error("Invalid event arguments.");
        }

        if (pin) {
          pin(
            await sha256(
              JSON.stringify([
                descriptor.name,
                descriptor.inputSchema,
                descriptor.payloadSchema,
                delivery,
              ]),
            ),
          );
        }

        checkSource();

        return run(client, selector, descriptor);
      },
    );

    checkSource();

    return result;
  };

  return {
    list,
    poll: (rule: Automation, cursor: string | null, pin?: (digest: string) => void) =>
      withEvent(
        rule,
        "poll",
        async (client, selector, descriptor) => {
          const params = PollEventsRequestParamsSchema.parse({
            ...selector,
            cursor,
            maxEvents: MAX_EVENTS,
          });

          const result = await client.request(
            { method: EVENTS_POLL_METHOD, params },
            PollEventsResultSchema,
            options,
          );

          const payload = validator.getValidator(descriptor.payloadSchema);

          if (
            result.events.length > MAX_EVENTS ||
            result.events.some(
              (event) => event.name !== selector.name || !payload(event.data).valid,
            )
          ) {
            throw new Error("The MCP server returned events outside the discovered contract.");
          }

          if (result.hasMore === true && (result.cursor === null || result.cursor === undefined)) {
            throw new Error("The MCP server advertised more events without a cursor.");
          }

          return result;
        },
        pin,
      ),
    subscribe: (
      rule: Automation,
      url: string,
      secret: string,
      pin?: (digest: string) => void,
      cursor?: string | null,
    ) => {
      if (
        rule.when?.event?.name === EXECUTOR_EVENT &&
        rule.when.event.delivery === "webhook" &&
        cursor !== undefined &&
        cursor !== null
      ) {
        return Promise.reject(new Error("Executor event subscriptions require a null cursor."));
      }

      return withEvent(
        rule,
        "webhook",
        async (client, selector) => {
          if (!safeUrl(new URL(url), store.options.local)) {
            throw new Error("Invalid MCP webhook endpoint.");
          }

          const executor = selector.name === EXECUTOR_EVENT;

          const params = SubscribeEventsRequestParamsSchema.parse({
            ...selector,
            cursor: executor ? null : (cursor ?? null),
            delivery: { mode: "webhook", url, secret },
          });

          const result = await client.request(
            { method: EVENTS_SUBSCRIBE_METHOD, params },
            SubscribeEventsResultSchema,
            options,
          );

          if (reflected({ url, token: secret }, JSON.stringify(result))) {
            throw new Error("The MCP server returned the webhook secret.");
          }

          return result;
        },
        pin,
      );
    },
    unsubscribe: async (rule: Automation, url: string) => {
      await withEvent(rule, "webhook", async (client, selector) => {
        const params = UnsubscribeEventsRequestParamsSchema.parse({
          ...selector,
          delivery: { url, ...(selector.name === EXECUTOR_EVENT && { mode: "webhook" }) },
        });

        await client.request(
          { method: EVENTS_UNSUBSCRIBE_METHOD, params },
          UnsubscribeEventsResultSchema,
          options,
        );

        return null;
      });
    },
  };
};
