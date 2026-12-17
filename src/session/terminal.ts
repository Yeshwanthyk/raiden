import { LiveDoc } from "@earendil-works/pi-durable";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { fail } from "./result.ts";

const ALONE = "Call this tool directly as the only tool in a model response.";

export const terminal: (tool: ToolRegistration) => ToolRegistration = (tool) => ({
  ...tool,
  callers: ["model"],
  description: `${tool.description} ${ALONE}`,
  execute: async (args, api, context) => {
    const live = await api.snapshot(LiveDoc, api.conversationId, context);
    const slot = live?.tools?.[0];

    if (live?.tools?.length !== 1 || slot?.taskId !== api.taskId || slot.callId !== api.callId) {
      return fail(ALONE);
    }

    return tool.execute(args, api, context);
  },
});
