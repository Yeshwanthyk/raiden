import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Login, OFFER } from "../providers/contract.ts";
import type { ModelsStatus } from "../providers/contract.ts";
import { modelsText } from "./models.ts";

const STATUS = {
  chatgpt: Login.cases.signed_out.make({}),
  anthropic: "signed_out",
  claude: "active",
  "opencode-go": "signed_out",
} satisfies ModelsStatus;

const text = modelsText({ provider: "claude", model: "claude-opus-5-5", effort: "high" }, STATUS);

describe("the models an agent is told about", () => {
  it("names its own model and effort", () => {
    expect(text).toContain("You run on claude/claude-opus-5-5 at effort high.");
    expect(text).toContain(
      "Children inherit your model and effort unless a signed-in Subagent default applies or subagent_spawn overrides them.",
    );
  });

  it("lists every model it can start, with the efforts each takes", () => {
    expect(text).toContain("- claude/claude-fable-5-2: low, medium, high, xhigh, max");
    expect(text).toContain("- cloudflare/@cf/zai-org/glm-5.3: low, high, max");
  });

  it("offers current models to signed-in agents with their supported efforts", () => {
    const active = modelsText(
      { provider: "chatgpt", model: "gpt-6.3-astra" },
      {
        ...STATUS,
        chatgpt: Login.cases.active.make({}),
        "opencode-go": "active",
      },
    );

    expect(active).toContain("- chatgpt/gpt-6.3-astra: low, medium, high, xhigh, max");
    expect(active).toContain("- opencode-go/glm-5.4: low, high, max");
    expect(active).not.toContain("- anthropic/");
  });

  it("leaves out a provider that isn't signed in, and says so", () => {
    expect(text).not.toContain("- chatgpt/");
    expect(text).not.toContain("- anthropic/");
    expect(text).toContain("Not signed in, so not available: Amazon Bedrock, ChatGPT");
  });
});

it("refreshes the available models and efforts across sign-in and sign-out", () => {
  const status = fc.constantFrom("active", "signed_out");
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          chatgpt: fc.boolean(),
          local: fc.boolean(),
          ollama: status,
          bedrock: status,
          anthropic: status,
          claude: status,
          "opencode-go": status,
        }),
        { minLength: 2, maxLength: 12 },
      ),
      (steps) => {
        for (const step of steps) {
          const chatgpt = step.chatgpt
            ? Login.cases.active.make({})
            : Login.cases.signed_out.make({});

          const rendered = modelsText(
            { provider: "claude", model: "claude-opus-5-5", effort: "high" },
            { ...step, chatgpt },
          );

          const expected = {
            cloudflare: !step.local,
            chatgpt: step.chatgpt,
            ollama: step.local && step.ollama === "active",
            claude: !step.local && step.claude === "active",
            bedrock: step.bedrock === "active",
            anthropic: step.anthropic === "active",
            "opencode-go": step["opencode-go"] === "active",
          };

          for (const { provider, models } of OFFER) {
            const present = expected[provider];

            for (const model of models) {
              expect(
                rendered.includes(`- ${provider}/${model.id}: ${model.efforts.join(", ")}`),
              ).toBe(present);
            }
          }
        }
      },
    ),
    { numRuns: 35, seed: 690 },
  );
});
