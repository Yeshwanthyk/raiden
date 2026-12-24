import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { openFollowDecisions } from "./follow-decisions.ts";
import type { FrozenDecision } from "./follow-decisions.ts";

const home = (name: string) => env.Home.getByName(`follow-decisions-${name}`);

const withDecisions = <T>(
  name: string,
  run: (decisions: ReturnType<typeof openFollowDecisions>) => T,
) => runInDurableObject(home(name), (_, state) => run(openFollowDecisions(state.storage.sql)));

const frozen = (rule: string, patch: Partial<FrozenDecision> = {}) =>
  ({
    rule,
    revision: 3,
    operation: "operation-1",
    target: "session-1",
    through: 42,
    checkpoint: "cursor-1",
    outcome: "draft",
    ...patch,
  }) satisfies FrozenDecision;

describe("follow decisions", () => {
  it("stores one frozen decision per rule and returns it exactly", async () => {
    await withDecisions("roundtrip", (decisions) => {
      const draft = frozen("draft-rule");

      expect(decisions.get("draft-rule")).toBeUndefined();
      expect(decisions.freeze(draft)).toBe(true);
      expect(decisions.get("draft-rule")).toEqual(draft);
      expect(
        decisions.freeze(
          frozen("resume-rule", { operation: "op-2", checkpoint: null, outcome: "resume" }),
        ),
      ).toBe(true);
      expect(decisions.get("resume-rule")).toEqual(
        frozen("resume-rule", { operation: "op-2", checkpoint: null, outcome: "resume" }),
      );
    });
  });

  it("treats an identical replay as success and rejects any changed field", async () => {
    await withDecisions("replay", (decisions) => {
      expect(decisions.freeze(frozen("rule"))).toBe(true);
      expect(decisions.freeze(frozen("rule"))).toBe(true);

      const changed: Array<Partial<FrozenDecision>> = [
        { revision: 4 },
        { operation: "operation-2" },
        { target: "session-2" },
        { through: 43 },
        { checkpoint: null },
        { checkpoint: "cursor-2" },
        { outcome: "resume" },
      ];

      for (const patch of changed) {
        expect(decisions.freeze(frozen("rule", patch))).toBe(false);
      }

      expect(decisions.get("rule")).toEqual(frozen("rule"));
    });
  });

  it("clears only the matching operation and drops the whole rule", async () => {
    await withDecisions("clear", (decisions) => {
      decisions.freeze(frozen("a"));
      decisions.freeze(frozen("b"));

      decisions.clear("a", "stale-operation");
      expect(decisions.get("a")).toEqual(frozen("a"));

      decisions.clear("a", "operation-1");
      expect(decisions.get("a")).toBeUndefined();
      expect(decisions.get("b")).toEqual(frozen("b"));

      expect(decisions.freeze(frozen("a", { operation: "operation-3", outcome: "resume" }))).toBe(
        true,
      );
      expect(decisions.get("a")).toEqual(
        frozen("a", { operation: "operation-3", outcome: "resume" }),
      );

      decisions.drop("a");
      expect(decisions.get("a")).toBeUndefined();
      decisions.drop("missing");
      expect(decisions.get("b")).toEqual(frozen("b"));
    });
  });

  it("survives reopen and keeps enforcing the frozen decision", async () => {
    await withDecisions("reopen", (decisions) => {
      expect(decisions.freeze(frozen("persisted"))).toBe(true);
    });

    await evictDurableObject(home("reopen"));

    await withDecisions("reopen", (decisions) => {
      expect(decisions.get("persisted")).toEqual(frozen("persisted"));
      expect(decisions.freeze(frozen("persisted"))).toBe(true);
      expect(decisions.freeze(frozen("persisted", { through: 99 }))).toBe(false);
      expect(decisions.get("persisted")).toEqual(frozen("persisted"));
    });
  });
});
