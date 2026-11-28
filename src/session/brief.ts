import type { PromptSection, ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { MAX_FILES } from "../files/media.ts";
import { BRIEF_CHARS, BRIEF_TITLE_CHARS, BriefArgs } from "../protocol/desk.ts";
import { VISUAL_CHARS, VISUAL_GUIDE } from "../protocol/visual.ts";

const briefOf = Schema.decodeUnknownOption(BriefArgs);

const text = (said: string) => [{ type: "text" as const, text: said }];

const refused = (detail: string) => ({ output: text(detail), isError: true });

export type BriefHost = {
  readonly missing: (files: ReadonlyArray<string>) => Promise<ReadonlyArray<string>>;
  readonly post: (callId: string, brief: BriefArgs) => Promise<boolean>;
};

const NEEDED = `Give a title of 1 to ${BRIEF_TITLE_CHARS} characters, a body of 1 to ${BRIEF_CHARS}, at most ${MAX_FILES} file ids from this chat, and a visual of at most ${VISUAL_CHARS} characters starting with an "== <kind>" line.`;

export const runBrief = async (
  host: BriefHost,
  args: Parameters<typeof briefOf>[0],
  callId: string,
) => {
  const brief = briefOf(args);

  if (Option.isNone(brief)) {
    return refused(NEEDED);
  }

  const [missing] = await host.missing(brief.value.files ?? []);

  if (missing !== undefined) {
    return refused(`File ${missing} isn't in this chat.`);
  }

  return (await host.post(callId, brief.value))
    ? { output: text("Posted to the owner's Desk."), isError: false }
    : refused("The Desk didn't take the brief; carry on and mention it in your answer.");
};

export const createBriefTool = (host: BriefHost) => {
  const tool: ToolRegistration = {
    name: "post_brief",
    description:
      "Post a short brief to the owner's Desk: progress worth knowing, work ready to review, a risk. It does not stop your turn and needs no answer; use ask_owner or report blocked for a decision. Post when something changed that the owner would want to see without opening this chat, not after every step.",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          maxLength: BRIEF_TITLE_CHARS,
          description:
            "Plain one-line headline naming the concrete outcome or risk (e.g. 'PR #49 ready to merge'). No hedging or filler.",
        },
        body: {
          type: "string",
          maxLength: BRIEF_CHARS,
          description:
            "Write for a busy owner skimming on their phone: clear, direct, zero filler. Lead with one short sentence stating the bottom line or what needs their eyes, then 2–4 crisp bullet points for what changed, what you verified, and any real gap. Format URLs as short markdown links like [PR #49](url), never raw URLs. Use active voice and plain product terms; cut internal thread/fixture numbers, tool-fallback narration, and throat-clearing unless the owner must act on them.",
        },
        tone: {
          type: "string",
          enum: ["progress", "review", "done", "risk"],
          description:
            "progress by default; review when something waits for the owner's eyes; done when finished or shipped; risk when blocked or broken.",
        },
        files: {
          type: "array",
          maxItems: MAX_FILES,
          items: { type: "string" },
          description: "Ids of files in this chat that show it, such as screenshots.",
        },
        visual: {
          type: "string",
          maxLength: VISUAL_CHARS,
          description: `Add a visual only when it explains something faster than the text, such as a measured comparison or a dependency. ${VISUAL_GUIDE}`,
        },
      },
      required: ["title", "body"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args, api) => runBrief(host, args, api.callId),
  };

  return tool;
};

export const createDeskSection = (guidance: () => Promise<string>) =>
  ({
    key: "desk",
    render: async () => guidance(),
  }) satisfies PromptSection;
