import { createProvider } from "@earendil-works/pi-ai";
import type { FetchFunction } from "@earendil-works/pi-ai";
import { remoteClaudeApi } from "./remote.ts";
import { CLAUDE_BILLING, CLAUDE_MODELS } from "./wire.ts";

const noClaude = (async () =>
  new Response("This deploy has no Claude container.", { status: 501 })) satisfies FetchFunction;

export const refusedToken = (reason: string) =>
  reason.startsWith(CLAUDE_BILLING) || /^(?:.*API Error: )?(?:401|403)\b/u.test(reason);

const mistaken = (key: string) =>
  key.startsWith("sk-ant-oat")
    ? undefined
    : key.startsWith("sk-ant-api")
      ? "that's an API key; paste the token `claude setup-token` prints (sk-ant-oat…), or use the Anthropic API key row"
      : "paste the token `claude setup-token` prints (sk-ant-oat…)";

export const claudeVendor = {
  name: "Claude",
  credential: "Claude setup token",
  provider: ({ claude = noClaude }: { readonly claude?: FetchFunction }) =>
    createProvider({
      id: "claude",
      name: "Claude",
      baseUrl: "claude-code:",
      auth: { apiKey: { name: "Claude setup token", resolve: async () => undefined } },
      models: CLAUDE_MODELS,
      api: remoteClaudeApi(claude),
    }),
  test: "claude-haiku-4-5",
  timeoutMs: 60_000,
  mistaken,
  refused: refusedToken,
} as const;
