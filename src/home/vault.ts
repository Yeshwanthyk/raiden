import { secretValues } from "./mcp-auth.ts";
import { Option, Schema } from "effect";
import type { GithubStatus } from "../protocol/home.ts";
import { ChatGptLogin, Device } from "../providers/chatgpt.ts";
import type { Vendor } from "../providers/contract.ts";

const GITHUB = "github";

const secretOf = Schema.decodeUnknownOption(
  Schema.Struct({ value: Schema.String, status: Schema.Literals(["active", "refused"]) }),
);

const CHATGPT = "chatgpt";

const MCP = "mcp:";

const mcpKind = (server: string) => `${MCP}${server}`;

const keyOf = Schema.decodeUnknownOption(Schema.Struct({ value: Schema.String }));

const loginOf = Schema.decodeUnknownOption(
  Schema.Struct({
    value: Schema.fromJsonString(ChatGptLogin),
    status: Schema.Literals(["active", "needs_login"]),
  }),
);

const pendingOf = Schema.decodeUnknownOption(
  Schema.Struct({
    device: Schema.fromJsonString(Device),
    expires_at: Schema.Number,
    poll_at: Schema.Number,
    error: Schema.NullOr(Schema.String),
  }),
);

export const openVault = (sql: SqlStorage) => {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS vault_secrets (kind TEXT PRIMARY KEY, value TEXT NOT NULL, status TEXT NOT NULL, updated INTEGER NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS vault_keys (vendor TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS vault_logins (kind TEXT PRIMARY KEY, device TEXT NOT NULL, expires_at INTEGER NOT NULL, poll_at INTEGER NOT NULL, error TEXT)",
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
    key: (vendor: Vendor) =>
      sql
        .exec("SELECT value FROM vault_keys WHERE vendor = ?", vendor)
        .toArray()
        .flatMap((raw) => Option.toArray(keyOf(raw)))[0]?.value ?? null,
    putKey: (vendor: Vendor, key: string) => {
      sql.exec(
        "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES (?, ?, ?)",
        vendor,
        key,
        Date.now(),
      );
    },
    dropKey: (vendor: Vendor) => {
      sql.exec("DELETE FROM vault_keys WHERE vendor = ?", vendor);
    },
    secrets: () => [
      ...sql
        .exec("SELECT value FROM vault_secrets WHERE kind = ?", GITHUB)
        .toArray()
        .flatMap((raw) => Option.toArray(keyOf(raw)))
        .map(({ value }) => value),
      ...sql
        .exec("SELECT value FROM vault_keys")
        .toArray()
        .flatMap((raw) => Option.toArray(keyOf(raw)))
        .map(({ value }) => value),
      ...sql
        .exec("SELECT value, status FROM vault_secrets WHERE kind = ?", CHATGPT)
        .toArray()
        .flatMap((raw) => Option.toArray(loginOf(raw)))
        .flatMap(({ value }) => [value.accessToken, value.refreshToken, value.idToken]),
      ...sql
        .exec("SELECT kind,value FROM vault_secrets WHERE kind LIKE ?", `${MCP}%`)
        .toArray()
        .flatMap((row) => secretValues(String(row.kind), String(row.value))),
    ],
    mcpToken: (server: string) =>
      sql
        .exec("SELECT value FROM vault_secrets WHERE kind = ?", mcpKind(server))
        .toArray()
        .flatMap((raw) => Option.toArray(keyOf(raw)))[0]?.value ?? null,
    putMcpToken: (server: string, token: string) => {
      sql.exec(
        "INSERT OR REPLACE INTO vault_secrets (kind, value, status, updated) VALUES (?, ?, 'active', ?)",
        mcpKind(server),
        token,
        Date.now(),
      );
    },
    dropMcpToken: (server: string) => {
      sql.exec("DELETE FROM vault_secrets WHERE kind = ?", mcpKind(server));
    },
    login: () =>
      sql
        .exec("SELECT value, status FROM vault_secrets WHERE kind = ?", CHATGPT)
        .toArray()
        .flatMap((raw) => Option.toArray(loginOf(raw)))[0],
    putLogin: (login: ChatGptLogin) => {
      sql.exec(
        "INSERT OR REPLACE INTO vault_secrets (kind, value, status, updated) VALUES (?, ?, 'active', ?)",
        CHATGPT,
        JSON.stringify(login),
        Date.now(),
      );
    },
    needsLogin: () => {
      sql.exec("UPDATE vault_secrets SET status = 'needs_login' WHERE kind = ?", CHATGPT);
    },
    dropLogin: () => {
      sql.exec("DELETE FROM vault_secrets WHERE kind = ?", CHATGPT);
      sql.exec("DELETE FROM vault_logins WHERE kind = ?", CHATGPT);
    },
    pending: () =>
      sql
        .exec("SELECT device, expires_at, poll_at, error FROM vault_logins WHERE kind = ?", CHATGPT)
        .toArray()
        .flatMap((raw) => Option.toArray(pendingOf(raw)))[0],
    wait: (device: Device, expiresAt: number) => {
      sql.exec(
        "INSERT OR REPLACE INTO vault_logins (kind, device, expires_at, poll_at, error) VALUES (?, ?, ?, ?, NULL)",
        CHATGPT,
        JSON.stringify(device),
        expiresAt,
        Date.now() + device.intervalMs,
      );
    },
    later: (at: number) => {
      sql.exec("UPDATE vault_logins SET poll_at = ? WHERE kind = ?", at, CHATGPT);
    },
    slower: (device: Device, at: number) => {
      sql.exec(
        "UPDATE vault_logins SET device = ?, poll_at = ? WHERE kind = ?",
        JSON.stringify(device),
        at,
        CHATGPT,
      );
    },
    done: () => {
      sql.exec("DELETE FROM vault_logins WHERE kind = ?", CHATGPT);
    },
    ended: (error: string) => {
      sql.exec(
        "UPDATE vault_logins SET error = ?, poll_at = ? WHERE kind = ?",
        error,
        Number.MAX_SAFE_INTEGER,
        CHATGPT,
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
