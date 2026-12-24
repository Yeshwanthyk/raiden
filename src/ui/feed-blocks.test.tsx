import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FeedBlock } from "../protocol/feed.ts";
import { FeedBlocks } from "./feed-blocks.tsx";

const remote = "https://example.com/pixel.png";

const html = (block: FeedBlock) => renderToStaticMarkup(<FeedBlocks blocks={[block]} />);

const avatar = (src: string) =>
  html({ kind: "diff", rows: [{ label: "Owner", to: "Robin", avatar: src }] });

describe("Feed blocks", () => {
  it("shows Raiden and embedded avatars but never loads one from another site", () => {
    expect(avatar("/avatars/robin.png")).toContain('src="/avatars/robin.png"');
    expect(avatar("data:image/png;base64,AA==")).toContain('src="data:image/png;base64,AA=="');

    for (const src of [remote, "//example.com/pixel.png", String.raw`/\\example.com/pixel.png`]) {
      expect(avatar(src)).not.toContain("<img");
    }
  });

  it("drops images from summaries", () => {
    const out = html({ kind: "summary", text: `Ready ![pixel](${remote})` });

    expect(out).toContain("Ready");
    expect(out).not.toContain("<img");
  });

  it("renders HTML visuals without scripts", () => {
    const out = html({ kind: "visual", format: "html", title: "Table", source: "<p>Ready</p>" });

    expect(out).toContain('sandbox=""');
  });

  it("refuses a chart that closes its own script tag", () => {
    const source = "== board A\n*x: y\n</script><script>1</script>";
    const out = html({ kind: "visual", format: "chart", title: "Board", source });

    expect(out).toContain("unsafe markup");
    expect(out).not.toContain("<iframe");
  });
});
