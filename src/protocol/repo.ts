import { Schema } from "effect";

export const Repo = Schema.String.check(
  Schema.isPattern(/^(?!\.+\/)[A-Za-z0-9_.-]{1,100}\/(?!\.+$)[A-Za-z0-9_.-]{1,100}$/u),
);

export const sameRepo = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

const GITHUB_ITEM =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:\/(issues|pull)\/(\d+))?(?:[/?#]\S*)?$/u;

export const parseGithubLink = (text: string) => {
  const url = text.trim();

  const match = GITHUB_ITEM.exec(url);

  if (match === null) {
    return undefined;
  }

  const [, repo, kind, number] = match;

  if (repo === undefined) {
    return undefined;
  }

  if (kind === "issues") {
    return {
      repo,
      prompt: `Fix issue #${number}: ${url}\n\nRead it, make the change and prepare a pull request.`,
    };
  }

  if (kind === "pull") {
    return {
      repo,
      prompt: `Review pull request #${number}: ${url}\n\nRead the diff and list what's wrong, most serious first.`,
    };
  }

  return { repo, prompt: "" };
};
