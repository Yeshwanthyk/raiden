import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import {
  MOST_STEPS,
  NOTE_CHARS,
  OPEN_TRACKS,
  STEP_CHARS,
  TRACK_TITLE_CHARS,
  TrackArgs,
} from "../protocol/desk.ts";
import type { Tracked } from "../protocol/desk.ts";
import { VISUAL_CHARS, VISUAL_GUIDE } from "../protocol/visual.ts";
import { fail, say, toolParameters } from "./result.ts";

const trackOf = Schema.decodeUnknownOption(TrackArgs);

export type TrackHost = {
  readonly track: (callId: string, args: TrackArgs) => Promise<Tracked>;
};

const NEEDED = `Give a key of lowercase letters, digits and dashes (at most 48), a title of 1 to ${TRACK_TITLE_CHARS} characters, at most ${MOST_STEPS} steps each with a label of at most ${STEP_CHARS} characters and a state of done, now, todo or skipped, a note of at most ${NOTE_CHARS} characters, and a visual of at most ${VISUAL_CHARS} characters starting with an "== <kind>" line.`;

const SAID = {
  tracked: "Updated the card on the owner's Desk.",
  older: "Kept the newer card already on the Desk.",
  full: `This chat already has ${OPEN_TRACKS} cards in progress. Finish one with status done or failed, or update one by its key.`,
  gone: "This chat is gone from the owner's list, so the Desk didn't take the card.",
  failed: "The Desk didn't take the card; carry on and mention it in your answer.",
} satisfies Record<Tracked, string>;

export const runTrack = async (
  host: TrackHost,
  args: Parameters<typeof trackOf>[0],
  callId: string,
) => {
  const track = trackOf(args);

  if (Option.isNone(track)) {
    return fail(NEEDED);
  }

  const tracked = await host.track(callId, track.value);

  return say(SAID[tracked], tracked !== "tracked" && tracked !== "older");
};

const TrackParameters = toolParameters(TrackArgs, {
  key: "Names the card, such as migrate-orders. Reuse it to update.",
  title: "What the work is.",
  status: "working until it ends.",
  steps: "The plan, in order. Send the whole list each time it changes.",
  note: "One line on where it stands, or why it failed.",
  visual: VISUAL_GUIDE,
});

export const createTrackTool = (host: TrackHost) => {
  const tool: ToolRegistration = {
    name: "track_work",
    description: `Show ongoing work on the owner's Desk. Reuse the same key as work moves. Omitted fields keep their last value. Name the task and give each step a concrete verb. Add a note if a blocker or next check needs explaining. Finish with status done or failed. Use post_brief for a result and ask_owner for a decision. The card shows "Needs you" while you wait for the owner.`,
    parameters: TrackParameters,
    replay: "safe",
    execute: async (args, api) => runTrack(host, args, api.callId),
  };

  return tool;
};
