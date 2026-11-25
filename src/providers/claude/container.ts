import { DurableObject } from "cloudflare:workers";
import type { FetchFunction } from "@earendil-works/pi-ai";
import { CLAUDE_HEALTH, CLAUDE_PORT, CLAUDE_STREAM } from "./wire.ts";

const IDLE_MS = 10 * 60_000;

const START_TIMEOUT_MS = 30_000;

const waitReady = async (port: Fetcher, deadline: number) => {
  while (Date.now() < deadline) {
    try {
      const answer = await port.fetch(CLAUDE_HEALTH, {
        signal: AbortSignal.timeout(deadline - Date.now()),
      });

      if (answer.ok) {
        return;
      }
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 250);
    });
  }

  throw new Error("Claude container did not become ready in time.");
};

export class Claude extends DurableObject<Env> {
  #starting: Promise<void> | undefined;

  async #ensure(container: Container) {
    if (this.#starting !== undefined) {
      await this.#starting;

      return;
    }

    const start = (async () => {
      if (!container.running) {
        const image = container.images["app"];

        if (image === undefined) {
          throw new Error('This deploy has no "app" image for the Claude container.');
        }

        container.start({ image, enableInternet: true, instance: "standard-2" });
      }

      await container.setInactivityTimeout(IDLE_MS);
      await waitReady(container.getTcpPort(CLAUDE_PORT), Date.now() + START_TIMEOUT_MS);
    })().finally(() => {
      this.#starting = undefined;
    });

    this.#starting = start;
    await start;
  }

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
