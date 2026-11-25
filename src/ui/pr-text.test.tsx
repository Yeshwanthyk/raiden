import { describe, expect, it } from "vitest";
import { prText } from "./pr-text.ts";

const ID = "c3c5af8e-bcd6-4ad2-a6c5-7e14f3995ce2";

const PLAIN = `https://github.com/user-attachments/assets/${ID}`;

const SIGNED = `https://private-user-images.githubusercontent.com/1/2-${ID}.png?jwt=x`;

describe("prText", () => {
  it("swaps a GitHub attachment for its signed URL and leaves unknown ones alone", () => {
    const other = PLAIN.replace("c3c5", "ffff");

    expect(prText(`![a](${PLAIN}) ![b](${other})`, [{ id: ID, url: SIGNED }])).toBe(
      `![a](${SIGNED}) ![b](${other})`,
    );
  });

  it("draws the HTML GitHub allows as markdown", () => {
    expect(
      prText(
        `<!-- note -->\n<details>\n<summary>More</summary>\n\n<img width="300" alt="two [phones]" src="${PLAIN}">\n</details>`,
        [{ id: ID, url: SIGNED }],
      ),
    ).toBe(`**More**\n\n\n\n![two phones](${SIGNED})`);
  });

  it("keeps the words of HTML it has no markdown for", () => {
    expect(
      prText('<h6>Plan</h6><dl><dt><b>Files</b></dt></dl><a href="https://x.test">x</a>', []),
    ).toBe("Plan\n\n\nFiles\n\n[x](https://x.test)");
  });

  it("keeps a summary or link on one line whatever it wraps", () => {
    expect(
      prText(
        '<summary>\n<b>More</b>\n</summary><a href="https://x.test">\n<picture><img src="https://i.test/a" alt="i"></picture>\n</a>',
        [],
      ),
    ).toBe("**More**\n\n[![i](https://i.test/a)](https://x.test)");
  });

  it("names a GitHub alert", () => {
    expect(prText("> [!CAUTION]\n> Careful.", [])).toBe("> **Caution** \n> Careful.");
  });

  it("leaves a generic type that is not HTML alone", () => {
    expect(prText("Returns Array<string> and a < b", [])).toBe("Returns Array<string> and a < b");
  });

  it("links a bare attached video", () => {
    const url = SIGNED.replace(".png", ".mp4");

    expect(prText(PLAIN, [{ id: ID, url }])).toBe(`[Video](${url})`);
  });

  it("never touches code", () => {
    const code = '```html\n<details><img src="a"></details>\n```';

    expect(prText(`Use \`<img src="a">\`\n\n${code}`, [])).toBe(`Use \`<img src="a">\`\n\n${code}`);
  });
});
