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

const trackOf = Schema.decodeUnknownOption(TrackArgs);

const text = (said: string) => [{ type: "text" as const, text: said }];

const refused = (detail: string) => ({ output: text(detail), isError: true });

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
    return refused(NEEDED);
  }

  const tracked = await host.track(callId, track.value);

  return { output: text(SAID[tracked]), isError: tracked !== "tracked" && tracked !== "older" };
};

export const createTrackTool = (host: TrackHost) => {
  const tool: ToolRegistration = {
    name: "track_work",
    description: `Keep a live progress card on the owner's Desk for work that takes a while, so they can follow it without opening this chat. Call it with a new key to open a card, then with the same key as the work moves: each call replaces the card, and fields you leave out keep their last value. Set status done or failed when it ends. Use post_brief for a one-off update and ask_owner for a decision; the card shows "Needs you" by itself while you wait on the owner.`,
    parameters: {
      type: "object",
      properties: {
        key: {
          type: "string",
          pattern: "^[a-z0-9][a-z0-9-]{0,47}$",
          description: "Names the card, such as migrate-orders. Reuse it to update.",
        },
        title: { type: "string", maxLength: TRACK_TITLE_CHARS, description: "What the work is." },
        status: {
          type: "string",
          enum: ["working", "done", "failed"],
          description: "working until it ends.",
        },
        steps: {
          type: "array",
          maxItems: MOST_STEPS,
          description: "The plan, in order. Send the whole list each time it changes.",
          items: {
            type: "object",
            properties: {
              label: { type: "string", maxLength: STEP_CHARS },
              state: { type: "string", enum: ["done", "now", "todo", "skipped"] },
            },
            required: ["label", "state"],
            additionalProperties: false,
          },
        },
        note: {
          type: "string",
          maxLength: NOTE_CHARS,
          description: "One line on where it stands, or why it failed.",
        },
        visual: { type: "string", maxLength: VISUAL_CHARS, description: VISUAL_GUIDE },
      },
      required: ["key", "title"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args, api) => runTrack(host, args, api.callId),
  };

  return tool;
};
