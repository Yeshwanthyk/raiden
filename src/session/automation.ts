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
      "Load the automations skill for setup and run history. Schedule tasks and read-only checks. Use mode task to run work in a fresh Thread using the target's project, runner and tools. Give it self-contained instructions and verification steps. Use mode check only to monitor published activity. Only create, change or run automations at the owner's request. Use list or inspect for progress and results. A Captain can also manage its direct Threads' automations.",
    parameters: toolParameters(AutomationArgs, {
      action:
        "Create requires name, prompt, time, zone and model. Inspect returns history. Run now leaves the calendar unchanged. Delete and private are owner UI only.",
      mode: "Use task for work, check for read-only monitoring. Required on create.",
      feed: "Owner-only MCP feed setup. Direct the owner to Desk → Automations to authorize the read and optional write.",
      gate: "Task gate before any model call, including Run now. Use commits for new default-branch commits, activity for changed published facts, failures for changes to current errors, custom for JavaScript or always for every run. Choose a gate that fits the owner's request.",
      gateCode:
        "Custom gate only. JavaScript body with facts.sessions, facts.briefs and facts.tracks. Return true, false or {wakeAgent: boolean, key?: string}. No network, files or tools.",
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

      if (parsed.value.action === "create" && !parsed.value.mode) {
        return fail("Choose mode task for work or check for read-only monitoring.");
      }

      const result = await manage(parsed.value, api.callId);

      return "error" in result ? fail(result.error) : say(JSON.stringify(result));
    },
  }) satisfies ToolRegistration;
