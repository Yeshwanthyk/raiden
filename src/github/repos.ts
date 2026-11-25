import { Option, Schema } from "effect";
import { Repo } from "../protocol/repo.ts";

const PER_PAGE = 100;

const catalogOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ full_name: Repo }))),
);

export type Listed =
  | { readonly ok: true; readonly repos: ReadonlyArray<string>; readonly nextPage: number | null }
  | { readonly ok: false; readonly status: number };

export const listRepos = async (token: string, page: number) => {
  const url = new URL("https://api.github.com/user/repos");

  url.searchParams.set("page", String(page));
  url.searchParams.set("per_page", String(PER_PAGE));
  url.searchParams.set("sort", "pushed");

  const answer = await fetch(url, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "raiden",
      "x-github-api-version": "2022-11-28",
    },
  });

  const body = await answer.text();

  const catalog = catalogOf(body);

  if (answer.status !== 200 || Option.isNone(catalog)) {
    return { ok: false, status: answer.status } satisfies Listed;
  }

  return {
    ok: true,
    repos: catalog.value.map((repo) => repo.full_name),
    nextPage: page < 100 && /rel="next"/u.test(answer.headers.get("link") ?? "") ? page + 1 : null,
  } satisfies Listed;
};
