import { parsePatchFiles } from "@pierre/diffs";
import { useMemo } from "react";
import { Review } from "./diff.tsx";
import { countsOf } from "./review.ts";

const Diff = ({
  patch,
  id,
  onSendFeedback,
}: {
  patch: string;
  id: string;
  onSendFeedback?: ((message: string) => Promise<void>) | undefined;
}) => {
  const files = useMemo(
    () =>
      parsePatchFiles(patch, { cacheKeyPrefix: id }).flatMap((parsed) =>
        parsed.files.map((source) => ({ ...source, source, ...countsOf([source]) })),
      ),
    [patch, id],
  );

  return <Review files={files} onSendFeedback={onSendFeedback} />;
};

export default Diff;
