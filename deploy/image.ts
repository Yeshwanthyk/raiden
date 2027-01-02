import { readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeImage } from "./claude/image.ts";
import { push } from "./oci.ts";
import { sandboxImage } from "./sandbox.ts";

const images = [await sandboxImage(), await claudeImage()];

const pins = readFileSync(join(import.meta.dirname, "../wrangler.jsonc"), "utf8");

const drifted = images.filter((image) => !pins.includes(image.reference));

if (process.argv.includes("--digest")) {
  process.stdout.write(images.map((image) => `${image.reference}\n`).join(""));
} else if (drifted.length > 0) {
  throw new Error(
    `wrangler.jsonc does not pin ${drifted.map((image) => image.reference).join(" and ")}; the image inputs changed.`,
  );
} else {
  for (const image of images) {
    await push(image);
    process.stdout.write(`published ${image.reference}\n`);
  }
}
