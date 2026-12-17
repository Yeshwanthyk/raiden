import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { AutomationArgs } from "../protocol/automation.ts";
import type { AutomationView } from "../protocol/automation.ts";
import { fail, say, toolParameters } from "./result.ts";

type Manage = (args: AutomationArgs, key: string) => Promise<AutomationView | { error: string }>;

const parse = Schema.decodeUnknownOption(AutomationArgs);

export const automationTool = (manage: Manage) =>
  ({
    name: "automation",
    description:
      "Manage read-only scheduled checks of published activity, with Desk briefs and run history. Only schedule or change checks at the owner's request. Never claim external monitoring. Use list or inspect to check progress without running. A Captain may manage its own and its Threads' checks. Never schedule another check from an automation.",
    parameters: toolParameters(AutomationArgs, {
      action:
        "Create requires name, prompt, time, zone and model. Inspect returns history. Run now leaves the calendar unchanged. Delete and private are owner UI only.",
      id: "Automation id from list. Omit on create.",
      revision:
        "Current rule revision required for every change, run or cancellation. Read with inspect.",
      target: "Target session id, defaults to this chat. Immutable.",
      time: "24-hour local HH:MM.",
      zone: "IANA time zone, e.g. Asia/Kolkata.",
      days: "Defaults to daily.",
      weekday: "For weekly schedules, Sunday 0 to Saturday 6.",
      model:
        "Use provider/model from the signed-in models list. This choice stays independent of this chat.",
      effort: "Supported effort for the chosen model.",
      run: "Run id for cancel or to inspect one occurrence.",
      before: "Cursor returned by inspect for older runs.",
    }),
    replay: "safe",
    execute: async (args, api) => {
      const parsed = parse(args);

      if (Option.isNone(parsed)) {
        return fail("Invalid automation arguments. Use HH:MM and an IANA time zone.");
      }

      const result = await manage(parsed.value, api.callId);

      return "error" in result ? fail(result.error) : say(JSON.stringify(result));
    },
  }) satisfies ToolRegistration;
