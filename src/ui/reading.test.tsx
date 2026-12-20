import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mergeDraft } from "./annotate.ts";
import { quoteReading, readingIndex, settleNotice, UserMessage, wrapIndex } from "./reading.tsx";

describe("reading motions", () => {
  it("clamps every generated motion to a mounted stop", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.array(fc.constantFrom(-1, 1)),
        (length, keys) => {
          let at = 0;

          for (const direction of keys) {
            at = readingIndex(at, direction, length);
            expect(at).toBeGreaterThanOrEqual(0);
            expect(at).toBeLessThan(length);
          }
        },
      ),
    );
  });

  it("preserves the draft and repeated annotations without sending", () => {
    expect(
      mergeDraft(
        mergeDraft("existing", quoteReading("first\npassage", "note one")),
        quoteReading("second", "note two"),
      ),
    ).toBe("existing\n\n> first\n> passage\n\nnote one\n\n> second\n\nnote two");
  });

  it("wraps Captain navigation circularly at both ends", () => {
    expect(wrapIndex(2, 1, 3)).toBe(0);
    expect(wrapIndex(0, -1, 3)).toBe(2);
    expect(wrapIndex(-1, 1, 3)).toBe(0);
    expect(wrapIndex(-1, -1, 3)).toBe(2);
    expect(wrapIndex(0, 1, 0)).toBe(-1);
  });

  it("reports settle and unsettle status labels for the vim toggle", () => {
    expect(settleNotice(false)).toBe("Settled");
    expect(settleNotice(undefined)).toBe("Settled");
    expect(settleNotice(true)).toBe("Unsettled");
  });
});

const renderMessage = (text: string) => renderToStaticMarkup(<UserMessage id={12} text={text} />);

describe("sent annotations", () => {
  it("pairs each quoted passage with its reply, preserving existing text and line breaks", () => {
    const first = quoteReading("first\n\npassage", "first note\n\nmore detail");
    const second = quoteReading("second", "keep <this> literal");
    const html = renderMessage(mergeDraft(mergeDraft("intro", first), second));

    expect(html).toContain('data-reading-line="12"');
    expect(html.match(/<blockquote[^>]*>[\s\S]*?<\/blockquote>[^<]+/gu)).toEqual([
      '<blockquote class="reading-quote">first\n\npassage</blockquote>first note\n\nmore detail',
      '<blockquote class="reading-quote">second</blockquote>keep &lt;this&gt; literal',
    ]);
    expect(html).toContain(">intro</div>");
  });

  it("leaves standalone quotes, commands and code samples as plain text", () => {
    for (const text of [
      "> quoted only",
      "> command\noutput\n\nexplanation",
      "~~~text\n\n> sample\n\nresponse\n~~~",
      "a > b\n\nplain",
    ]) {
      const html = renderMessage(text);

      expect(html).not.toContain("<blockquote");
      expect(html).toContain(text.replaceAll(">", "&gt;"));
    }
  });
});
