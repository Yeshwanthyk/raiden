import { Schema } from "effect";
import type { Refusable } from "../core/edge.ts";
import type { Refused } from "../protocol/home.ts";

export class NoKey extends Schema.TaggedError<NoKey>()("NoKey", {}) implements Refusable {
  get refusal() {
    return {
      status: 400,
      message: "Idempotency-Key must be non-blank and at most 256 characters.",
    } as const;
  }
}

export class BadBody extends Schema.TaggedError<BadBody>()("BadBody", {}) implements Refusable {
  get refusal() {
    return {
      status: 400,
      message:
        'The body must be {"repo": "owner/name"} for a project, {"id", "repo", "text", "title"?, "parent"?} for a session, where "parent" is a live Captain and the session is not one itself, or {"id", "from", "at"?} for a fork.',
    } as const;
  }
}

export class Conflict
  extends Schema.TaggedError<Conflict>()("Conflict", { id: Schema.String })
  implements Refusable
{
  get refusal() {
    return {
      status: 409,
      message: `Session ${this.id} already exists under another Idempotency-Key or repo.`,
    } as const;
  }
}

export class Unforkable
  extends Schema.TaggedError<Unforkable>()("Unforkable", {
    id: Schema.String,
    reason: Schema.String,
  })
  implements Refusable
{
  get refusal() {
    return {
      status: 409,
      message: `Session ${this.id} can't be forked now: ${this.reason}.`,
    } as const;
  }
}

export class Busy
  extends Schema.TaggedError<Busy>()("Busy", { id: Schema.String, open: Schema.String })
  implements Refusable
{
  get refusal() {
    return {
      status: 409,
      message: `Not settled while work is running: ${this.open}.`,
    } as const;
  }
}

export const answer = (error: NoKey | BadBody | Conflict | Unforkable | Busy) =>
  Response.json({ error: { _tag: error._tag, message: error.refusal.message } } satisfies Refused, {
    status: error.refusal.status,
  });
