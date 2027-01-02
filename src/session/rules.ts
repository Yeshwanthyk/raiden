import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { checkedTool, fail, say } from "./result.ts";

const KEY = "owner-rules";

const MOST = 20;

const RULE_CHARS = 500;

const Rules = Schema.Array(Schema.String);

const rulesOf = Schema.decodeUnknownOption(Rules);

const Args = Schema.Struct({
  action: Schema.Literals(["keep", "drop"]),
  text: Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(RULE_CHARS)),
});

export const openRules = (kv: SyncKvStorage) => {
  const read = () => Option.getOrUndefined(rulesOf(kv.get(KEY)));

  return {
    read,
    keep: (text: string) => {
      const rules = read() ?? [];

      if (rules.includes(text)) {
        return true;
      }

      if (rules.length >= MOST) {
        return false;
      }

      kv.put(KEY, [...rules, text]);

      return true;
    },
    drop: (text: string) => {
      const rules = read() ?? [];

      if (!rules.includes(text)) {
        return false;
      }

      kv.put(
        KEY,
        rules.filter((rule) => rule !== text),
      );

      return true;
    },
  };
};

export const ruled = (rules: ReadonlyArray<string> | undefined) =>
  rules === undefined
    ? ""
    : rules.length === 0
      ? "\n\nThe owner has withdrawn every standing rule. Ignore any earlier list."
      : `\n\nThe owner's standing rules, word for word. This list replaces any earlier one:\n${rules
          .map((rule) => `- ${rule.replaceAll("\n", "\n  ")}`)
          .join("\n")}`;

export type RulesHost = {
  readonly quoted: (text: string) => Promise<boolean>;
  readonly rules: ReturnType<typeof openRules>;
};

const checked = checkedTool(
  Args,
  {
    action: "keep to add a rule, drop when the owner withdraws or replaces it.",
    text: "keep: the owner's exact words. drop: the saved rule exactly as listed.",
  },
  `Give action keep or drop and text of 1 to ${RULE_CHARS} characters.`,
);

export const createRulesTool = ({ quoted, rules }: RulesHost) =>
  ({
    name: "standing_rule",
    callers: ["model"],
    replay: "safe",
    description:
      "Save a rule the owner set for all of the work, in their exact words. Every later subagent_spawn and subagent_send carries the current list, and so do your Threads' Subagents. Children already working see a change only with your next message to them.",
    ...checked(async ({ action, text }) => {
      if (action === "keep" && !(await quoted(text))) {
        return fail("A standing rule must quote one of the owner's messages exactly.");
      }

      if (!rules[action](text)) {
        const known = (rules.read() ?? []).map((rule) => `- ${rule}`).join("\n");

        return fail(
          action === "keep"
            ? `At most ${MOST} rules. Drop one first.`
            : `No such rule. Saved rules:\n${known || "none"}`,
        );
      }

      const now = (rules.read() ?? []).map((rule) => `- ${rule}`).join("\n");

      return say(
        `Standing rules now:\n${now || "none"}\nSend open children this change if it affects them.`,
      );
    }),
  }) satisfies ToolRegistration;
