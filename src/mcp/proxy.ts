import { WorkerEntrypoint } from "cloudflare:workers";
import type { Schema } from "effect";
import { OWNER } from "../home/object.ts";
import type { Fetch } from "../providers/chatgpt.ts";
import { callTool } from "./client.ts";
import type { Failed, McpCall, McpTarget } from "./client.ts";

const network: Fetch = async (input, init) => fetch(input, init);

export const proxyCall = async (
  fetch: Fetch,
  target: McpTarget | null,
  tool: string,
  args: Schema.Json,
) =>
  target === null
    ? ({ ok: false, reason: `raiden has no MCP tool named ${tool}.` } satisfies Failed)
    : callTool(fetch, target, tool, args);

export const ownerCall = (env: Env) => {
  const call: McpCall = async (server, tool, args) =>
    proxyCall(network, await env.Home.getByName(OWNER).mcpForProxy(server, tool), tool, args);

  return call;
};

export class McpProxy extends WorkerEntrypoint<Env, Partial<{ session: string }>> {
  async call(server: string, tool: string, args: Schema.Json) {
    if (this.ctx.props.session === undefined) {
      return { ok: false, reason: "Only a session calls MCP tools." } satisfies Failed;
    }

    return ownerCall(this.env)(server, tool, args);
  }
}
