import { DurableObject } from "cloudflare:workers";
import type { FetchFunction } from "@earendil-works/pi-ai";
import { containerStartup } from "../readiness.ts";
import { CLAUDE_HEALTH, CLAUDE_PORT, CLAUDE_STREAM } from "./wire.ts";

const IDLE_MS = 10 * 60_000;

export class Claude extends DurableObject<Env> {
  readonly #ensure = containerStartup("Claude", CLAUDE_PORT, CLAUDE_HEALTH, IDLE_MS, {
    instance: "standard-2",
  });

  override async fetch(request: Request) {
    const container = this.ctx.container;

    if (container === undefined) {
      return new Response("This deploy has no Claude container.", { status: 501 });
    }

    if (request.method !== "POST" || request.url !== CLAUDE_STREAM) {
      return new Response("Not found.", { status: 404 });
    }

    try {
      await this.#ensure(container);

      return await container.getTcpPort(CLAUDE_PORT).fetch(request);
    } catch (error) {
      return new Response(error instanceof Error ? error.message : String(error), { status: 503 });
    }
  }
}

export const claudeFrom = (claude: DurableObjectNamespace<Claude>) =>
  (async (input, init) =>
    claude.getByName("claude").fetch(new Request(input, init))) satisfies FetchFunction;
