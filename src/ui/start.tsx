import { Schema } from "effect";
import { appPrompt } from "./box.tsx";
import { NewSession } from "./new-session.tsx";
import { useSessions } from "./sessions.tsx";

const StartSearch = Schema.Struct({
  repo: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literal("captain")),
  box: Schema.optional(Schema.String),
});

export const startSearchOf = Schema.decodeUnknownOption(StartSearch);

export const StartScreen = ({
  repo,
  kind,
  box,
  onKind,
}: typeof StartSearch.Type & { onKind: (kind: "session" | "captain") => void }) => {
  const { boxes } = useSessions();

  const row = box === undefined ? undefined : boxes.get(box);

  return (
    <NewSession
      preset={repo}
      prompt={row === undefined ? undefined : appPrompt(row.name)}
      startingKind={kind ?? "session"}
      onKind={onKind}
    />
  );
};
