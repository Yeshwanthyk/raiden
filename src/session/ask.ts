import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { HTML_CHARS, HtmlSource } from "../protocol/html.ts";
import { VISUAL_CHARS, VISUAL_GUIDE, VisualSource } from "../protocol/visual.ts";
import { Asked, LABEL_CHARS, MOST_OPTIONS, QUESTION_CHARS } from "./state.ts";

export const AskArgs = Schema.Struct({
  ...Asked.fields,
  visual: Schema.optionalKey(VisualSource),
  html: Schema.optionalKey(HtmlSource),
});

export type AskArgs = typeof AskArgs.Type;

const questionOf = Schema.decodeUnknownOption(AskArgs);

const text = (said: string) => [{ type: "text" as const, text: said }];

const refused = (detail: string) => ({ output: text(detail), isError: true });

const ended = (said: string) => ({
  output: text(said),
  isError: false,
  control: { terminate: true },
});

const askedText = ({ question, why, options = [] }: AskArgs) =>
  [
    `Asked: ${question}`,
    ...(why === undefined ? [] : [why]),
    ...options.map(({ label, detail }) =>
      detail === undefined ? `- ${label}` : `- ${label}: ${detail}`,
    ),
    "Your turn ends here; the owner's answer arrives as their next message.",
  ].join("\n");

export type Asking = "asked" | "overtaken" | "refused";

export type AskHost = {
  readonly ask: (callId: string, question: AskArgs) => Promise<Asking>;
};

const NEEDED = `Give a question of 1 to ${QUESTION_CHARS} characters and, if it has choices, 2 to ${MOST_OPTIONS} options with different labels, each label and detail at most ${LABEL_CHARS} characters. A visual is viz grammar of at most ${VISUAL_CHARS} characters starting with an "== <kind>" line.`;

export const runAsk = async (
  host: AskHost,
  args: Parameters<typeof questionOf>[0],
  callId: string,
) => {
  const question = questionOf(args);

  if (Option.isNone(question)) {
    return refused(NEEDED);
  }

  const outcome = await host.ask(callId, question.value);

  if (outcome === "refused") {
    return refused("This chat can't take a question now.");
  }

  return outcome === "asked"
    ? ended(askedText(question.value))
    : ended(
        "Not asked: the owner has already sent another message, and it comes next. Ask again if it leaves the question open.",
      );
};

export const createAskTool = (host: AskHost) => {
  const tool: ToolRegistration = {
    name: "ask_owner",
    description:
      "Ask the owner something only they can decide or do, and stop until they answer. The chat shows as waiting on them. Give choices when you can, best first. A new question replaces one still open, so include it.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", maxLength: QUESTION_CHARS },
        why: {
          type: "string",
          maxLength: QUESTION_CHARS,
          description: "Why you cannot settle it yourself.",
        },
        options: {
          type: "array",
          minItems: 2,
          maxItems: MOST_OPTIONS,
          description: "The choices, best first, each with its own label.",
          items: {
            type: "object",
            properties: {
              label: {
                type: "string",
                maxLength: LABEL_CHARS,
                description: "The answer the owner sends by choosing it.",
              },
              detail: { type: "string", maxLength: LABEL_CHARS },
            },
            required: ["label"],
            additionalProperties: false,
          },
        },
        visual: { type: "string", maxLength: VISUAL_CHARS, description: VISUAL_GUIDE },
        html: {
          type: "string",
          maxLength: HTML_CHARS,
          description:
            "Optional self-contained interactive HTML/CSS/SVG snippet rendered inline on the Desk card (uses :root theme CSS variables, transparent outer background, no vh/height:100%).",
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args, api) => runAsk(host, args, api.callId),
  };

  return tool;
};
