import { parsePatchFiles } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { useEffect, useMemo, useState } from "react";

const WIDE = "(min-width: 600px)";

const DARK = "(prefers-color-scheme: dark)";

const useMedia = (query: string) => {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);

  useEffect(() => {
    const list = window.matchMedia(query);

    const change = () => setMatches(list.matches);

    list.addEventListener("change", change);

    return () => list.removeEventListener("change", change);
  }, [query]);

  return matches;
};

const Diff = ({ patch, id }: { patch: string; id: string }) => {
  const files = useMemo(
    () => parsePatchFiles(patch, { cacheKeyPrefix: id }).flatMap((parsed) => parsed.files),
    [patch, id],
  );

  const wide = useMedia(WIDE);

  const dark = useMedia(DARK);

  return (
    <ul className="change-files">
      {files.map((file) => (
        <li className="change-file" key={file.name} data-file={file.name}>
          <div className="change-name">{file.name}</div>
          <FileDiff
            className="change-diff"
            fileDiff={file}
            options={{
              diffStyle: wide ? "split" : "unified",
              overflow: "wrap",
              disableFileHeader: true,
              themeType: dark ? "dark" : "light",
            }}
          />
        </li>
      ))}
    </ul>
  );
};

export default Diff;
