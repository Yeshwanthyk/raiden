import type { PromptSection, ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { MAX_FILES } from "../files/media.ts";
import {
  BRIEF_ACTION_CHARS,
  BRIEF_ACTION_DETAIL_CHARS,
  BRIEF_CHARS,
  BRIEF_TITLE_CHARS,
  BriefArgs,
  MOST_BRIEF_ACTIONS,
  NOTE_CHARS,
} from "../protocol/desk.ts";
import { HTML_CHARS } from "../protocol/html.ts";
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
        actions: {
          type: "array",
          maxItems: MOST_BRIEF_ACTIONS,
          description:
            "Optional 1-tap next-step buttons for the owner (up to 4, best first). Tapping one sends reply (or label) back to this chat without blocking your turn. Offer actions on review or risk briefs whenever obvious next moves exist (e.g. 'Merge PR #49', 'Verify on eval').",
          items: {
            type: "object",
            properties: {
              label: { type: "string", maxLength: BRIEF_ACTION_CHARS },
              detail: { type: "string", maxLength: BRIEF_ACTION_DETAIL_CHARS },
              reply: {
                type: "string",
                maxLength: NOTE_CHARS,
                description:
                  "Exact instruction sent back to this chat when tapped; defaults to label.",
              },
            },
            required: ["label"],
            additionalProperties: false,
          },
        },
        html: {
          type: "string",
          maxLength: HTML_CHARS,
          description:
            "Optional self-contained interactive HTML/CSS/SVG snippet rendered inline on the Desk card (uses :root theme CSS variables, transparent outer background, no vh/height:100%). Use for interactive mockups or rich comparisons.",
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
