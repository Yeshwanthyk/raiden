import { Schema } from "effect";

export const Diff = Schema.TaggedUnion({
  clean: {},
  changed: { patch: Schema.String },
  unreadable: { reason: Schema.Literals(["too_many_files", "failed", "not_ready"]) },
});
