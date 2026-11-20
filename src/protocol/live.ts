import { applyImmutable } from "@earendil-works/chord/delta";
import { Option } from "effect";
import { LiveFrame } from "./session.ts";
import type { View } from "./session.ts";

export type Held = { readonly view: View; readonly rev: number };

export const advance = (held: Held | undefined, frame: LiveFrame) =>
  LiveFrame.match(frame, {
    snapshot: (snapshot) => Option.some({ view: snapshot.view, rev: snapshot.rev } satisfies Held),
    ops: (ops) =>
      held === undefined || ops.rev !== held.rev + 1
        ? Option.none<Held>()
        : Option.some({ view: applyImmutable(held.view, ops.ops), rev: ops.rev } satisfies Held),
  });
