import { WorkerEntrypoint } from "cloudflare:workers";
import type { Schema } from "effect";
import { OWNER } from "../home/object.ts";
import type { Failed, McpCall } from "./client.ts";

export const ownerCall = (env: Env) => {
  const call: McpCall = async (server, tool, args) =>
    env.Home.getByName(OWNER).callMcp(server, tool, args);

  return call;
};

export class McpProxy extends WorkerEntrypoint<Env, Partial<{ session: string }>> {
  async call(server: string, tool: string, args: Schema.Json) {
    if (!this.ctx.props.session) {
      return { ok: false, reason: "Only a session calls MCP tools." } satisfies Failed;
    }

    return this.env.Home.getByName(OWNER).callMcp(server, tool, args, this.ctx.props.session);
  }
}
