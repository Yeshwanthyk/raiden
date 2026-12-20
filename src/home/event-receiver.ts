import {
  generateWebhookSecret,
  verifyWebhookRequest,
} from "@modelcontextprotocol/client/ext/events";
import type { McpVault } from "./mcp-auth.ts";

import type { Signal } from "./follow-sources.ts";

const secretKey = (rule: string, revision: number) => `events:${rule}:${revision}`;
const status = (code: number) => new Response(null, { status: code });
const retry = new Error("Retry webhook delivery");

export const openReceiver = (
  storage: DurableObjectStorage,
  vault: McpVault,
  accept: (rule: string, revision: number, event: Signal) => boolean,
) => {
  const { sql } = storage;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS event_callbacks(rule TEXT NOT NULL, revision INTEGER NOT NULL, subscription TEXT, PRIMARY KEY(rule, revision))",
  );

  sql.exec(
    "CREATE TABLE IF NOT EXISTS event_pending(rule TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(rule, revision))",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS event_webhooks(rule TEXT NOT NULL, revision INTEGER NOT NULL, id TEXT NOT NULL, PRIMARY KEY(rule, revision, id))",
  );

  const binding = (rule: string, revision: number) =>
    sql
      .exec<{ subscription: string | null; pending: number }>(
        "SELECT c.subscription, EXISTS(SELECT 1 FROM event_pending p WHERE p.rule=c.rule AND p.revision=c.revision) AS pending FROM event_callbacks c WHERE c.rule=? AND c.revision=?",
        rule,
        revision,
      )
      .toArray()
      .at(0);

  const prepare = (rule: string, revision: number) =>
    storage.transactionSync(() => {
      const key = secretKey(rule, revision);
      const previous = vault.mcpToken(key);

      if (previous !== null) {
        sql.exec(
          "INSERT INTO event_pending(rule, revision) VALUES (?, ?) ON CONFLICT DO NOTHING",
          rule,
          revision,
        );

        return previous;
      }

      const secret = generateWebhookSecret();
      vault.putMcpToken(key, secret);
      sql.exec("INSERT INTO event_callbacks(rule, revision) VALUES (?, ?)", rule, revision);

      return secret;
    });

  const bind = (rule: string, revision: number, subscription: string) => {
    storage.transactionSync(() => {
      sql.exec(
        "UPDATE event_callbacks SET subscription=? WHERE rule=? AND revision=? AND (subscription IS NULL OR EXISTS(SELECT 1 FROM event_pending WHERE rule=? AND revision=?))",
        subscription,
        rule,
        revision,
        rule,
        revision,
      );
      sql.exec("DELETE FROM event_pending WHERE rule=? AND revision=?", rule, revision);
    });
  };

  const drop = (rule: string, revision: number) => {
    storage.transactionSync(() => {
      sql.exec("DELETE FROM event_webhooks WHERE rule=? AND revision=?", rule, revision);
      sql.exec("DELETE FROM event_pending WHERE rule=? AND revision=?", rule, revision);
      sql.exec("DELETE FROM event_callbacks WHERE rule=? AND revision=?", rule, revision);
      vault.dropMcpToken(secretKey(rule, revision));
    });
  };

  const receive = async (rule: string, revision: number, request: Request) => {
    const key = secretKey(rule, revision);
    const initial = binding(rule, revision);
    const secret = vault.mcpToken(key);

    if (!initial || secret === null) {
      return status(404);
    }

    const verified = await verifyWebhookRequest(request, {
      forSubscription: (id) => (id === initial.subscription ? [secret] : undefined),
      pending: () => (initial.subscription === null || initial.pending ? [secret] : []),
    });

    if (verified.kind === "rejected") {
      return verified.response;
    }

    const current = binding(rule, revision);

    if (!current || vault.mcpToken(key) !== secret) {
      return status(503);
    }

    if (verified.kind === "verification") {
      return current.subscription === null ||
        current.pending ||
        current.subscription === verified.subscriptionId
        ? verified.response
        : status(503);
    }

    if (current.subscription !== verified.subscriptionId) {
      return status(503);
    }

    let event: Signal;

    if (verified.kind === "event") {
      event = { kind: "event", id: verified.event.eventId, name: verified.event.name };

      if (verified.event.cursor !== undefined) {
        event.cursor = verified.event.cursor;
      }
    } else if (verified.kind === "gap") {
      event = { kind: "gap", id: verified.webhookId, cursor: verified.cursor };
    } else {
      event = { kind: "terminated", id: verified.webhookId };
    }

    try {
      storage.transactionSync(() => {
        const inserted = sql.exec(
          "INSERT INTO event_webhooks VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
          rule,
          revision,
          verified.webhookId,
        ).rowsWritten;

        if (inserted) {
          sql.exec(
            "DELETE FROM event_webhooks WHERE rule=? AND revision=? AND rowid <= (SELECT rowid FROM event_webhooks WHERE rule=? AND revision=? ORDER BY rowid DESC LIMIT 1 OFFSET 4096)",
            rule,
            revision,
            rule,
            revision,
          );
        }

        if (inserted && !accept(rule, revision, event)) {
          throw retry;
        }
      });
    } catch (error) {
      if (error === retry) {
        return status(503);
      }

      throw error;
    }

    await storage.sync();

    return status(200);
  };

  return { prepare, bind, drop, receive };
};
