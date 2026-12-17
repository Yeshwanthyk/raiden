import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PrDiff, prFile } from "./diff.tsx";
import FileContent, { metadata } from "./diff-content.tsx";

const url = "https://github.com/acme/widget/pull/5/files";

const change = {
  filename: "src/module.py",
  status: "modified",
  additions: 1,
  deletions: 1,
  patch: "@@ -15 +20 @@\n-old\n+new",
};

describe("PR files", () => {
  it("starts a large review with every path selectable and no mounted diffs", () => {
    const files = Array.from({ length: 97 }, (_, i) => ({
      ...change,
      filename: `src/module_${i}.py`,
    }));

    const html = renderToStaticMarkup(
      <PrDiff listing={{ files, total: 97, next: null }} url={url} />,
    );

    expect(html.match(/aria-expanded="false"/gu)).toHaveLength(97);
    expect(html).toContain("module_96.py");
    expect(html).toContain("Filter files");
    expect(html).not.toContain("Loading diff");
  });

  it("keeps exact renamed paths and the first hunk's review line numbers", () => {
    const filename = 'src/a b/quoted"\nmodule.py';
    const file = prFile({ ...change, filename, previous_filename: "old.py", status: "renamed" });
    expect(metadata(file)).toMatchObject({
      name: filename,
      prevName: "old.py",
      type: "rename-changed",
      hunks: [{ additionStart: 20, deletionStart: 15, additionLines: 1, deletionLines: 1 }],
    });
  });

  it("distinguishes missing and incomplete patches and offers GitHub for both", () => {
    const missing = prFile({ filename: "large.dat", additions: 10, deletions: 0, status: "added" });
    const partial = prFile({ ...change, additions: 5 });
    const absent = renderToStaticMarkup(<FileContent file={missing} url={url} />);
    const short = renderToStaticMarkup(<FileContent file={partial} url={url} />);
    expect(absent).toContain("No inline diff");
    expect(short).toContain("Partial diff");
    expect(absent).toContain(url);
    expect(short).toContain(url);
  });
});
