import { parsePatchFiles } from "@pierre/diffs";
import { memo, useMemo } from "react";
import type { SendFeedback } from "./changes.tsx";
import { Review } from "./diff.tsx";
import { countsOf } from "./review.ts";

const Diff = ({
  patch,
  id,
  onSendFeedback,
}: {
  patch: string;
  id: string;
  onSendFeedback?: SendFeedback | undefined;
}) => {
  const files = useMemo(
    () =>
      parsePatchFiles(patch, { cacheKeyPrefix: id }).flatMap((parsed) =>
        parsed.files.map((source) => ({ ...source, source, ...countsOf([source]) })),
      ),
    [patch, id],
  );

  return (
    <Review
      files={files}
      onSendFeedback={onSendFeedback ? (message) => onSendFeedback(id, message) : undefined}
    />
  );
};

export default memo(Diff);
