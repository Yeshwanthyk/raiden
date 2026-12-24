import { Predicate } from "effect";
import type { Automation } from "../protocol/automation.ts";
import type { AutomationHost } from "./automations.ts";

const minute = 60_000;
const day = 1440 * minute;

export type Signal = {
  kind: "event" | "gap" | "terminated";
  id: string;
  name?: string;
  cursor?: string | null;
};

const gapSignal = () => ({ kind: "gap", id: "gap:" + crypto.randomUUID() }) satisfies Signal;

export async function maintainSource(
  storage: DurableObjectStorage,
  host: AutomationHost,
  rule: Automation,
  live: () => boolean,
  enqueue: (event: Signal) => boolean,
) {
  const { sql } = storage;
  const event = rule.when?.event;
  const row = sql.exec("SELECT * FROM follow_state WHERE rule=?", rule.id).toArray()[0];

  if (!event || !row || Number(row.refresh) > Date.now()) {
    return;
  }

  if (!host.events) {
    throw new Error("Events unavailable");
  }

  const events = host.events;

  const pin = (digest: string) => {
    if (!live()) {
      throw new Error("Event no longer active.");
    }

    sql.exec("INSERT OR IGNORE INTO follow_descriptors(rule,digest) VALUES(?,?)", rule.id, digest);

    if (
      sql.exec("SELECT digest FROM follow_descriptors WHERE rule=?", rule.id).one().digest !==
      digest
    ) {
      throw new Error("Event contract changed.");
    }
  };

  const cursor = Predicate.isString(row.cursor) ? row.cursor : null;

  if (event.delivery === "poll") {
    const page = await events.poll(rule, cursor, pin);

    if (!live()) {
      return;
    }

    storage.transactionSync(() => {
      const nextCursor = page.cursor ?? null;
      const gap = page.truncated === true || (cursor !== null && nextCursor === null);

      for (const entry of page.events) {
        if (!enqueue({ kind: "event", id: entry.eventId, name: entry.name })) {
          throw new Error("Event queue full");
        }
      }

      if (gap && !enqueue(gapSignal())) {
        throw new Error("Event queue full");
      }

      const delay =
        page.hasMore && nextCursor !== cursor
          ? 1000
          : Math.max((rule.when?.intervalMinutes ?? 1) * minute, page.nextPollMs ?? 0);

      sql.exec(
        "UPDATE follow_state SET refresh=?,cursor=?,gap=max(gap,?) WHERE rule=?",
        Date.now() + delay,
        nextCursor,
        Number(gap),
        rule.id,
      );
    });

    return;
  }

  if (!host.receiver || !Predicate.isString(row.url)) {
    throw new Error("Webhook unavailable");
  }

  const secret = host.receiver.prepare(rule.id, rule.revision);
  await storage.sync();

  if (!live()) {
    return;
  }

  const result = await events.subscribe(rule, row.url, secret, pin, cursor);

  if (!live()) {
    await events.unsubscribe(rule, row.url).catch(() => undefined);

    return;
  }

  const now = Date.now();
  const ttl = result.refreshBefore === null ? day : Date.parse(result.refreshBefore) - now;

  if (!Number.isFinite(ttl) || ttl <= 0) {
    throw new Error("Invalid lease");
  }

  const nextCursor = result.cursor === undefined ? cursor : (result.cursor ?? null);

  const gap =
    result.truncated === true ||
    result.deliveryStatus?.active === false ||
    (cursor !== null && nextCursor === null);

  const receiver = host.receiver;
  const renewal = Math.max(1000, Math.floor(ttl * 0.8));
  storage.transactionSync(() => {
    receiver.bind(rule.id, rule.revision, result.id);

    if (gap && !enqueue(gapSignal())) {
      throw new Error("Event queue full");
    }

    sql.exec(
      "UPDATE follow_state SET refresh=?,cursor=CASE WHEN cursor IS ? THEN ? ELSE cursor END,gap=max(gap,?) WHERE rule=?",
      now + (result.deliveryStatus?.active === false ? Math.min(minute, renewal) : renewal),
      cursor,
      nextCursor,
      Number(gap),
      rule.id,
    );
  });
}
