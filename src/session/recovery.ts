import { GenerationTask, hook, LiveDoc, ToolTask } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { REPORT_RETRY } from "../protocol/conversation.ts";

const decode = Schema.decodeUnknownOption(
  Schema.Struct({
    inputs: Schema.String,
    task: Schema.Number,
    original: Schema.String,
    operations: Schema.Array(Schema.String),
  }),
);

const KEY = "report-recovery";

export const reportRecovery = (
  storage: DurableObjectStorage,
  assigned: () => Promise<ReadonlyArray<string>>,
) => {
  const read = () => Option.getOrUndefined(decode(storage.kv.get(KEY)));

  const recovering = (inputs: ReadonlyArray<number> | undefined) =>
    inputs !== undefined && inputs.length > 0 && read()?.inputs === inputs.join(",");

  return {
    initial: (key: string) => {
      const current = read();

      return current?.operations.includes(key) ? current.original : undefined;
    },
    hooks: [
      hook(GenerationTask, {
        onYield: async (answer, api, context) => {
          if (answer.stopReason !== "stop") {
            return;
          }

          const original = answer.content
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join("")
            .trim();

          if (!original) {
            return;
          }

          const operations = await assigned();

          if (operations.length === 0) {
            return;
          }

          const live = await api.snapshot(LiveDoc, api.conversationId, context);
          const inputs = live?.run?.inputs.join(",");

          if (!inputs) {
            return;
          }

          const prior = read();

          if (prior?.inputs === inputs && prior.task !== api.taskId) {
            return;
          }

          storage.kv.put(KEY, {
            inputs,
            task: api.taskId,
            operations,
            original: original.slice(0, 16_000),
          });

          return {
            kind: "continue",
            continue: REPORT_RETRY,
          };
        },
      }),
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          if (call.name === "report" || read() === undefined) {
            return;
          }

          const live = await api.snapshot(LiveDoc, api.conversationId, context);

          if (recovering(live?.run?.inputs)) {
            return { block: "Only report is available during report recovery." };
          }
        },
        afterTool: async (_, result, api, context) => {
          if (read() === undefined) {
            return;
          }

          const live = await api.snapshot(LiveDoc, api.conversationId, context);

          if (recovering(live?.run?.inputs)) {
            return { ...result, control: { terminate: true } };
          }
        },
      }),
    ],
  };
};
