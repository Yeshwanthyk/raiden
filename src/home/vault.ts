import { Option, Schema } from "effect";
import type { GithubStatus } from "../protocol/home.ts";

const GITHUB = "github";

const secretOf = Schema.decodeUnknownOption(
  Schema.Struct({ value: Schema.String, status: Schema.Literals(["active", "refused"]) }),
);

export const openVault = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS vault_secrets (kind TEXT PRIMARY KEY, value TEXT NOT NULL, status TEXT NOT NULL, updated INTEGER NOT NULL)",
  );

  const current = () =>
    sql
      .exec("SELECT value, status FROM vault_secrets WHERE kind = ?", GITHUB)
      .toArray()
      .flatMap((raw) => Option.toArray(secretOf(raw)))[0];

  return {
    token: () => {
      const secret = current();

      return secret?.status === "active" ? secret.value : null;
    },
    status: () => current()?.status ?? ("missing" satisfies typeof GithubStatus.Type),
    store: (token: string) => {
      sql.exec(
        "INSERT OR REPLACE INTO vault_secrets (kind, value, status, updated) VALUES (?, ?, 'active', ?)",
        GITHUB,
        token,
        Date.now(),
      );
    },
    refuse: (token: string) => {
      sql.exec(
        "UPDATE vault_secrets SET status = 'refused' WHERE kind = ? AND value = ?",
        GITHUB,
        token,
      );
    },
  };
};

export const checkToken = async (token: string) => {
  const answer = await fetch("https://api.github.com/user", {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "raiden",
      "x-github-api-version": "2022-11-28",
    },
  });

  await answer.body?.cancel();

  return answer.status;
};
