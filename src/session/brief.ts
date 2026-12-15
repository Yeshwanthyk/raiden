import type { PromptSection, ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { MAX_FILES } from "../files/media.ts";
import { BRIEF_CHARS, BRIEF_TITLE_CHARS, BriefArgs } from "../protocol/desk.ts";
import { VISUAL_CHARS, VISUAL_GUIDE } from "../protocol/visual.ts";
import { fail, say, toolParameters } from "./result.ts";

const briefOf = Schema.decodeUnknownOption(BriefArgs);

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
    return fail(NEEDED);
  }

  const [missing] = await host.missing(brief.value.files ?? []);

  if (missing !== undefined) {
    return fail(`File ${missing} isn't in this chat.`);
  }

  return (await host.post(callId, brief.value))
    ? say("Posted to the owner's Desk.")
    : fail("The Desk didn't take the brief; carry on and mention it in your answer.");
};

const BriefParameters = toolParameters(BriefArgs, {
  title:
    "Plain one-line headline naming the concrete outcome or risk (e.g. 'PR #49 ready to merge'). No hedging or filler.",
  body: "Write for a busy owner skimming on their phone: clear, direct, zero filler. Lead with one short sentence stating the bottom line or what needs their eyes, then 2–4 crisp bullet points for what changed, what you verified, and any real gap. Format URLs as short markdown links like [PR #49](url), never raw URLs. Use active voice and plain product terms; cut internal thread/fixture numbers, tool-fallback narration, and throat-clearing unless the owner must act on them.",
  tone: "progress by default; review when something waits for the owner's eyes; done when finished or shipped; risk when blocked or broken.",
  files: "Ids of files in this chat that show it, such as screenshots.",
  actions:
    "Optional 1-tap next-step buttons for the owner (up to 4, best first). Tapping one sends reply (or label) back to this chat without blocking your turn. Offer actions on review or risk briefs whenever obvious next moves exist (e.g. 'Merge PR #49', 'Verify on eval').",
  html: "Optional self-contained interactive HTML/CSS/SVG snippet rendered inline on the Desk card (uses :root theme CSS variables, transparent outer background, no vh/height:100%). Use for interactive mockups or rich comparisons.",
  visual: `Add a visual only when it explains something faster than the text, such as a measured comparison or a dependency. ${VISUAL_GUIDE}`,
});

export const createBriefTool = (host: BriefHost) => {
  const tool: ToolRegistration = {
    name: "post_brief",
    description:
      "Post a short brief to the owner's Desk: progress worth knowing, work ready to review, a risk. It does not stop your turn and needs no answer; use ask_owner or report blocked for a decision. Post when something changed that the owner would want to see without opening this chat, not after every step.",
    parameters: BriefParameters,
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
