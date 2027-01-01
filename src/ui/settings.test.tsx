import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_SOURCE, INSTRUCTIONS_BYTES } from "../protocol/skills.ts";
import type { SkillsStatus } from "../protocol/skills.ts";
import type { ModelChoice, ModelsStatus } from "../providers/contract.ts";
import { DEFAULT_MODEL, Login, startingModel } from "../providers/contract.ts";
import { accessSummary } from "./mcp.tsx";
import { matchingModels, roomAbove } from "./model-picker.tsx";
import {
  ago,
  defaultDetail,
  FIRST_DEFAULTS,
  inheritSubagent,
  instructionsState,
  mcpDetail,
  mcpReady,
  McpAdd,
  paneOf,
  Skills,
  skillsState,
} from "./settings.tsx";

const NOW = Date.UTC(2026, 0, 2, 12);

const EMPTY = {
  source: DEFAULT_SOURCE,
  sha: null,
  syncedAt: null,
  skills: [],
  skipped: [],
  error: null,
  syncing: false,
} satisfies SkillsStatus;

describe("skills section state", () => {
  it("moves from empty to synced to failed, with syncing first", () => {
    const synced = { ...EMPTY, sha: "a".repeat(40), syncedAt: NOW };

    expect(skillsState(EMPTY, false)).toBe("empty");
    expect(skillsState(synced, false)).toBe("synced");
    expect(skillsState({ ...synced, error: { message: "No.", at: NOW } }, false)).toBe("failed");
    expect(skillsState({ ...synced, syncing: true }, false)).toBe("syncing");
    expect(skillsState(EMPTY, true)).toBe("syncing");
  });

  it("says how long ago a sync ran", () => {
    expect(ago(NOW - 2 * 3600 * 1000, NOW)).toMatch(/2 hours ago/u);
    expect(ago(NOW - 10 * 1000, NOW)).toMatch(/now/u);
    expect(ago(NOW + 5000, NOW)).toMatch(/now/u);
  });
});

describe("instructions section state", () => {
  it("is clean, dirty, saving or over the byte limit", () => {
    expect(instructionsState("same", "same", false)).toBe("clean");
    expect(instructionsState("new", "old", false)).toBe("dirty");
    expect(instructionsState("new", "old", true)).toBe("saving");
    expect(instructionsState("é".repeat(INSTRUCTIONS_BYTES / 2 + 1), "", false)).toBe("over");
    expect(instructionsState("é".repeat(INSTRUCTIONS_BYTES / 2), "", false)).toBe("dirty");
  });
});

describe("default models", () => {
  const locked = {
    chatgpt: Login.cases.signed_out.make({}),
    anthropic: "signed_out",
    claude: "signed_out",
    "opencode-go": "signed_out",
  } satisfies ModelsStatus;

  const sonnet = { provider: "anthropic", model: "claude-sonnet-5-5" } satisfies ModelChoice;

  const astra = { provider: "chatgpt", model: "gpt-6.2-astra" } satisfies ModelChoice;

  const first = {
    provider: DEFAULT_MODEL.provider,
    model: DEFAULT_MODEL.id,
    effort: "high",
  } satisfies ModelChoice;

  it("starts Threads and Captains on the built-in model before any choice", () => {
    expect(FIRST_DEFAULTS).toStrictEqual({ captain: first, thread: first });
  });

  it("resets delegated work to inheritance without changing other defaults", () => {
    const saved = { captain: sonnet, thread: astra, subagent: first };

    expect(inheritSubagent(saved)).toStrictEqual({ captain: sonnet, thread: astra });
  });

  it("starts on the saved model while its provider is signed in", () => {
    expect(startingModel(sonnet, { ...locked, anthropic: "active" })).toStrictEqual(sonnet);
    expect(startingModel(astra, { ...locked, chatgpt: Login.cases.active.make({}) })).toStrictEqual(
      astra,
    );
    expect(startingModel(first, locked)).toStrictEqual(first);
  });

  it("falls back to the built-in model when the provider is signed out or lost its login", () => {
    expect(startingModel(sonnet, locked)).toStrictEqual(first);
    expect(
      startingModel(astra, { ...locked, chatgpt: Login.cases.needs_login.make({}) }),
    ).toStrictEqual(first);
  });

  it("uses a connected provider locally and preserves explicit choices in either runtime", () => {
    const bedrock = {
      provider: "bedrock",
      model: "global.anthropic.claude-sonnet-5",
    } satisfies ModelChoice;

    const connected = { ...locked, bedrock: "active" } satisfies ModelsStatus;
    const local = { ...connected, local: true };
    expect(startingModel(first, connected)).toEqual(first);
    expect(startingModel(first, local).provider).toBe("bedrock");
    expect(startingModel(bedrock, connected)).toEqual(bedrock);
    expect(startingModel(bedrock, local)).toEqual(bedrock);
    expect(startingModel(first, { ...local, ollama: "active" }).provider).toBe("ollama");
    expect(defaultDetail("Captain", first, { ...locked, local: true })).toBe(
      "Connect a model provider below.",
    );
  });

  it("keeps the saved model until the sign-in status is known", () => {
    expect(startingModel(sonnet, undefined)).toStrictEqual(sonnet);
  });

  it("says so only when the saved provider is signed out", () => {
    expect(defaultDetail("Captain", sonnet, locked)).toBe(
      "Anthropic is signed out. A new Captain starts on Workers AI until you sign in.",
    );
    expect(defaultDetail("Thread", sonnet, { ...locked, anthropic: "active" })).toBe("");
    expect(defaultDetail("Thread", { ...sonnet, provider: "claude" }, locked)).toBe(
      "Claude is signed out. A new Thread starts on Workers AI until you sign in.",
    );
    expect(defaultDetail("Thread", first, locked)).not.toContain("signed out");
  });
});

const chip = (top: number) => ({ top, bottom: top + 36 });

describe("model search", () => {
  it("matches a provider and version together without hiding the other provider's copy", () => {
    const [astra] = matchingModels(" 6.3 CHATGPT ");

    expect(astra?.models.map(({ id }) => id)).toContain("gpt-6.3-astra");
    expect(matchingModels("opencode go glm-5.4").map(({ provider }) => provider)).toEqual([
      "opencode-go",
    ]);
    expect(matchingModels("opus-5-5").map(({ provider }) => provider)).toEqual([
      "bedrock",
      "anthropic",
      "claude",
    ]);
    expect(matchingModels("unknown-model")).toEqual([]);
  });
});

describe("default model menu placement", () => {
  it("opens below while the menu fits there", () => {
    expect(roomAbove(chip(400), 186, 48, 844)).toBeUndefined();
    expect(roomAbove(chip(602), 186, 48, 844)).toBeUndefined();
  });

  it("opens above when below would clip and above has more room", () => {
    expect(roomAbove(chip(603), 186, 48, 844)).toBe(535);
    expect(roomAbove(chip(808), 186, 48, 844)).toBe(740);
  });

  it("stays below when both sides are short and below has more room", () => {
    expect(roomAbove(chip(100), 186, 48, 300)).toBeUndefined();
  });

  it("counts only the room under the header", () => {
    expect(roomAbove(chip(150), 186, 0, 330)).toBe(130);
    expect(roomAbove(chip(150), 186, 48, 330)).toBeUndefined();
  });
});

describe("MCP servers section", () => {
  it("summarises a server's tools and token", () => {
    const server = {
      name: "docs",
      url: "https://docs.example/mcp",
      tools: [{ name: "search", description: "Search the docs." }],
      error: null,
      updated: NOW,
      hasToken: true,
    };

    expect(mcpDetail(server)).toBe("1 tool · token saved");
    expect(mcpDetail({ ...server, tools: [], hasToken: false })).toBe("0 tools · no token");
  });

  it("is ready to add only with a valid name and a safe URL", () => {
    expect(mcpReady("docs", "https://docs.example/mcp")).toBe(true);
    expect(mcpReady("local", "http://localhost:8787/mcp")).toBe(true);
    expect(mcpReady("Docs", "https://docs.example/mcp")).toBe(false);
    expect(mcpReady("docs", "http://docs.example/mcp")).toBe(false);
    expect(mcpReady("docs", "https://user:pass@docs.example/mcp")).toBe(false);
    expect(mcpReady("", "https://docs.example/mcp")).toBe(false);
  });
});

describe("settings panes", () => {
  it("opens the pane a link names, MCP after sign-in, and Models otherwise", () => {
    expect(paneOf("", false)).toBe("agent-defaults");
    expect(paneOf("nothing-here", false)).toBe("agent-defaults");
    expect(paneOf("memory", false)).toBe("memory");
    expect(paneOf("mcp", false)).toBe("connections");
    expect(paneOf("", true)).toBe("connections");
  });

  it("summarises who can use a server's tools", () => {
    expect(accessSummary({ agents: "all", external: false, tools: null }, 3)).toBe(
      "All sessions and subagents · all tools",
    );
    expect(accessSummary({ agents: "main", external: false, tools: ["read"] }, 3)).toBe(
      "Main sessions only · 1 of 3 tools",
    );
  });
});

describe("settings connection forms", () => {
  it("keeps the source fields labeled after a sync fills them", () => {
    const html = renderToStaticMarkup(<Skills status={EMPTY} sync={async () => {}} />);

    for (const label of ["Repo", "Branch", "Folder"]) {
      expect(html).toContain(`>${label}<input`);
    }
  });

  it("labels each MCP field and identifies the optional secret", () => {
    const html = renderToStaticMarkup(<McpAdd run={async () => {}} />);

    for (const label of ["Name", "Server URL", "Token (optional)"]) {
      expect(html).toContain(`>${label}<input`);
    }

    expect(html).toContain('type="password"');
  });
});
