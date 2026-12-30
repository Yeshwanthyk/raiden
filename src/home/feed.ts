import { Option, Schema } from "effect";
import { sha256 } from "../core/sha256.ts";
import type { Automation, Run } from "../protocol/automation.ts";
import {
  actionServer,
  draftField,
  fallbackBlocks,
  FeedCard,
  FeedRequest,
  FeedSource,
  objectArgs,
  payload,
  validSource,
} from "../protocol/feed.ts";
import type { FeedBlock, FeedKind, FeedTools, FeedView } from "../protocol/feed.ts";
import type { McpCalled } from "../mcp/client.ts";

type Host = {
  tools: (source: FeedSource) => FeedTools;
  invoke: (
    id: string,
    server: string,
    name: string,
    args: Schema.Json,
    audience: "main" | "subagent",
    expectedRevision?: string,
    authorized?: () => boolean,
  ) => Promise<McpCalled>;
  active: (id: string, revision: number) => boolean;
  changed: () => void;
};

const { kind: _kind, app: _app, blocks: _blocks, ...shared } = FeedCard.fields;

const LegacyCard = Schema.Struct({ ...shared, source: FeedSource });

const storedOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([FeedCard, LegacyCard])),
);

const cardOf = (data: SqlStorageValue | undefined) => {
  const card = storedOf(data);

  if ("blocks" in card) {
    return card;
  }

  return {
    ...card,
    kind: "watch",
    app: card.source.server,
    blocks: fallbackBlocks("watch", card.draft, card.source.action?.field),
  } satisfies FeedCard;
};

const requestOf = Schema.decodeUnknownOption(Schema.fromJsonString(FeedRequest));

const jsonOf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));
const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));

const canonical: (value: Schema.Json) => Schema.Json = (value) => {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }

  if (value !== null && isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical(value[key] ?? null)]),
    );
  }

  return value;
};

const without: (value: Schema.Json, path: ReadonlyArray<string>) => Schema.Json = (
  value,
  [key, ...rest],
) => {
  if (key === undefined) {
    return value;
  }

  if (isList(value)) {
    return key === "*" ? value.map((item) => without(item, rest)) : value;
  }

  if (value === null || !isRecord(value) || !Object.hasOwn(value, key)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).flatMap(([name, child]) =>
      name !== key ? [[name, child]] : rest.length ? [[name, without(child, rest)]] : [],
    ),
  );
};

const compared = (original: string, ignore: FeedSource["ignore"]) => {
  const data = ignore ? jsonOf(original) : Option.none();

  return ignore && Option.isSome(data)
    ? JSON.stringify(
        canonical(ignore.reduce<Schema.Json>((v, path) => without(v, path.split(".")), data.value)),
      )
    : original;
};

const maxAge = 7 * 86_400_000;
const conflict = (error: string) => Response.json({ error }, { status: 409 });

export type WatchPost = {
  readonly kind: "watch";
  readonly source: FeedSource;
  readonly original: string;
  readonly fingerprint: string;
  readonly title: string;
  readonly detail: string;
  readonly blocks?: ReadonlyArray<FeedBlock> | undefined;
  readonly cta?: string | undefined;
};

export type CardPost = {
  readonly kind: Exclude<FeedKind, "watch">;
  readonly id?: string | undefined;
  readonly fingerprint: string;
  readonly title: string;
  readonly detail: string;
  readonly blocks?: ReadonlyArray<FeedBlock> | undefined;
  readonly session?: string | undefined;
  readonly cta?: string | undefined;
};

export type FeedPost = WatchPost | CardPost;

export const openFeed = (storage: DurableObjectStorage, host: Host) => {
  const { sql } = storage;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS feed_cards(id TEXT PRIMARY KEY, rule TEXT, version INTEGER, data TEXT, wake INTEGER, state TEXT, original TEXT)",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS feed_rules ON feed_cards(rule)");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS feed_patterns(id TEXT PRIMARY KEY,target TEXT,prompt TEXT,times INTEGER,last INTEGER,hidden INTEGER DEFAULT 0)",
  );

  sql.exec("CREATE INDEX IF NOT EXISTS feed_order ON feed_cards((state='open'))");
  sql.exec("CREATE INDEX IF NOT EXISTS feed_wake ON feed_cards(wake)");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS feed_intents(rule TEXT PRIMARY KEY, card TEXT, digest TEXT, intent TEXT)",
  );

  if (
    !sql
      .exec("PRAGMA table_info(feed_intents)")
      .toArray()
      .some((column) => column.name === "intent")
  ) {
    sql.exec("ALTER TABLE feed_intents ADD COLUMN intent TEXT");
  }

  sql.exec(
    "INSERT OR IGNORE INTO feed_intents(rule,card) SELECT rule,id FROM feed_cards WHERE state='unknown'",
  );

  const sending = new Set<string>();

  const unresolvedIntent = (rule: string) =>
    sql.exec("SELECT 1 FROM feed_intents WHERE rule=?", rule).toArray().length > 0;

  const reserved = (rule: string, card: string, digest: string, intent: string) =>
    sql
      .exec(
        "SELECT 1 FROM feed_intents WHERE rule=? AND card=? AND digest=? AND intent=?",
        rule,
        card,
        digest,
        intent,
      )
      .toArray().length > 0;

  const otherIntent = (rule: string, card: string, digest: string, intent: string) =>
    sql
      .exec(
        "SELECT 1 FROM feed_intents WHERE card<>? AND (rule=? OR digest=? OR intent=?) LIMIT 1",
        card,
        rule,
        digest,
        intent,
      )
      .toArray().length > 0;

  const release = (rule: string, card: string) =>
    sql.exec("DELETE FROM feed_intents WHERE rule=? AND card=?", rule, card);

  const latest = (rule: string) =>
    sql
      .exec("SELECT id FROM feed_cards WHERE rule=? ORDER BY rowid DESC LIMIT 1", rule)
      .toArray()[0]?.id;

  const get = (id: string) => {
    const [row] = sql.exec("SELECT data FROM feed_cards WHERE id=?", id).toArray();

    return row ? cardOf(row.data) : undefined;
  };

  const save = (card: FeedCard, original?: string) => {
    sql.exec(
      "INSERT OR REPLACE INTO feed_cards VALUES(?,?,?,?,?,?,coalesce(?,(SELECT original FROM feed_cards WHERE id=?)))",
      card.id,
      card.rule,
      card.version,
      JSON.stringify(card),
      card.status === "open" && card.until > Date.now() ? card.until : null,
      card.status,
      original ?? null,
      card.id,
    );
  };

  const view = () =>
    ({
      cards: sql
        .exec(
          "SELECT data FROM feed_cards ORDER BY state='open' DESC,state='unknown' DESC, rowid DESC LIMIT 100",
        )
        .toArray()
        .map((row) => cardOf(row.data)),
      suggestions: sql
        .exec(
          "SELECT p.* FROM feed_patterns p JOIN sessions s ON s.id=p.target WHERE p.hidden=0 AND p.times>=3 AND p.last>? AND s.settled=0 AND NOT EXISTS(SELECT 1 FROM automations a WHERE a.target=p.target AND json_extract(a.data,'$.prompt')=p.prompt) ORDER BY p.last DESC LIMIT 6",
          Date.now() - maxAge * 5,
        )
        .toArray()
        .map((row) => ({
          id: String(row.id),
          target: String(row.target),
          prompt: String(row.prompt),
          times: Number(row.times),
        })),
    }) satisfies FeedView;

  const valid = (source: FeedSource) => {
    const tools = host.tools(source);
    const action = source.action;

    return (
      validSource(source) &&
      tools.some(
        (t) =>
          t.server === source.server &&
          t.name === source.read &&
          t.revision === source.revision &&
          t.readable,
      ) &&
      (!action ||
        tools.some(
          (t) =>
            t.server === actionServer(source) &&
            t.name === action.tool &&
            t.revision === action.revision &&
            draftField(action.field, t.inputSchema),
        ))
    );
  };

  const observe = async (id: string, source: FeedSource, authorized?: () => boolean) => {
    const args = objectArgs(source.args);

    if (!valid(source) || Option.isNone(args)) {
      throw new Error("Connection changed");
    }

    const result = await host.invoke(
      id,
      source.server,
      source.read,
      args.value,
      source.audience ?? "main",
      source.revision,
      ...(authorized ? [authorized] : []),
    );

    if (!result.ok || result.isError || !result.text.trim() || result.text.length > 48_000) {
      throw new Error("Read failed");
    }

    const original = result.text.trim();

    return { original, fingerprint: await sha256(compared(original, source.ignore)) };
  };

  const retire = (id: string, remove: boolean) => {
    if (remove) {
      sql.exec("DELETE FROM feed_cards WHERE rule=?", id);

      return;
    }

    sql.exec("UPDATE feed_cards SET wake=NULL WHERE rule=?", id);

    for (const row of sql
      .exec("SELECT data FROM feed_cards WHERE rule=? AND state IN ('open','done')", id)
      .toArray()) {
      const card = cardOf(row.data);
      save({
        ...card,
        version: card.version + 1,
        status: "stale",
        result: "The watch or its source changed. Review the latest run.",
      });
    }
  };

  const post = (rule: Automation, run: Run, entry: FeedPost) => {
    const [prior] = sql
      .exec(
        "SELECT data FROM feed_cards WHERE rule=? AND state='open' ORDER BY rowid DESC LIMIT 1",
        rule.id,
      )
      .toArray();

    const previous = prior ? cardOf(prior.data) : undefined;

    if (entry.kind === "watch") {
      retire(rule.id, false);
    }

    const blocks = entry.blocks?.length
      ? entry.blocks
      : fallbackBlocks(
          entry.kind,
          entry.detail,
          entry.kind === "watch" ? entry.source.action?.field : undefined,
        );

    const cta =
      entry.kind === "watch"
        ? (entry.cta ??
          (entry.source.action
            ? entry.source.action.tool.toLowerCase().includes("send")
              ? "Send"
              : "Apply changes"
            : undefined))
        : entry.cta;

    if (entry.kind === "watch") {
      const base = {
        id: run.id,
        kind: "watch",
        rule: rule.id,
        revision: rule.revision,
        version: 1,
        target: rule.target,
        run: run.id,
        source: entry.source,
        fingerprint: entry.fingerprint,
        title: entry.title,
        app: entry.source.server,
        blocks,
        draft: entry.detail,
        args: entry.source.action?.args ?? "",
        at: Date.now(),
        until: previous?.until ?? 0,
        status: "open",
        rating: null,
        result: "",
      } satisfies Omit<FeedCard, "cta">;

      save(cta === undefined ? base : { ...base, cta }, entry.original);
    } else {
      const id = entry.id ?? run.id;
      const existing = get(id);

      const base = {
        id,
        kind: entry.kind,
        rule: rule.id,
        revision: rule.revision,
        version: existing ? existing.version + 1 : 1,
        target: rule.target,
        run: run.id,
        fingerprint: entry.fingerprint,
        title: entry.title,
        app: "raiden",
        blocks,
        draft: "",
        args: "",
        at: Date.now(),
        until: existing?.status === "open" ? existing.until : 0,
        status: "open",
        rating: null,
        result: "",
      } satisfies Omit<FeedCard, "session" | "cta">;

      const withSession = entry.session === undefined ? base : { ...base, session: entry.session };

      save(cta === undefined ? withSession : { ...withSession, cta });
    }

    sql.exec(
      "DELETE FROM feed_cards WHERE rule=? AND id NOT IN(SELECT id FROM feed_cards WHERE rule=? ORDER BY rowid DESC LIMIT 20) AND state IN ('done','stale','applied')",
      rule.id,
      rule.id,
    );
  };

  const response = () => {
    host.changed();

    return Response.json(view());
  };

  const review = async (req: Request) => {
    const body = await req.text();

    if (body.length > 160_000) {
      return conflict("Review request too large.");
    }

    const parsed = requestOf(body);

    if (Option.isNone(parsed)) {
      return conflict("Invalid review request.");
    }

    const { action, version, id, draft, args, until, destination } = parsed.value;

    if (action === "dismiss") {
      sql.exec("UPDATE feed_patterns SET hidden=1 WHERE id=?", id);

      return response();
    }

    const card = get(id);

    if (!card || version !== card.version) {
      return conflict("This card changed. Refresh before acting.");
    }

    if (
      (action === "apply" || action === "resolve" || action === "save") &&
      (card.kind !== "watch" || !card.source)
    ) {
      return conflict("Only watch cards support this action.");
    }

    const next = { ...card, version: version + 1 };

    if (action === "resolve") {
      if (
        card.status !== "unknown" ||
        sending.has(id) ||
        parsed.value.delivered === undefined ||
        card.kind !== "watch" ||
        !card.source ||
        destination !== actionServer(card.source)
      ) {
        return conflict("Verify the destination after the pending request finishes.");
      }

      storage.transactionSync(() => {
        const delivered = parsed.value.delivered;
        save({
          ...next,
          status: delivered ? "applied" : "stale",
          result: delivered
            ? "Owner verified delivery."
            : "Owner verified no delivery. No retry was sent.",
        });
        release(card.rule, id);
      });

      return response();
    }

    if (action === "restore" && (card.status === "done" || card.status === "open")) {
      save({ ...next, status: "open", until: 0 });

      return response();
    }

    if (card.status !== "open") {
      return conflict("This action has already been handled.");
    }

    switch (action) {
      case "useful":
      case "noise":
        save({ ...next, rating: action });
        break;
      case "done":
        save({ ...next, status: "done" });
        break;
      case "later":
        if (!until || until <= Date.now() || until > Date.now() + maxAge) {
          return conflict("Choose a time in the next seven days.");
        }

        save({ ...next, until });
        break;
      case "save": {
        if (card.kind !== "watch" || !card.source) {
          return conflict("Only watch cards support this action.");
        }

        if (!draft || !args || Option.isNone(objectArgs(args))) {
          return conflict("Provide a draft and a JSON object.");
        }

        let updated = false;

        const blocks: ReadonlyArray<FeedBlock> = next.blocks.map((block) => {
          if (!updated && block.kind === "draft") {
            updated = true;

            return { ...block, text: draft };
          }

          return block;
        });

        save({ ...next, args, draft, blocks });
        break;
      }

      case "apply": {
        const { source } = card;

        if (card.kind !== "watch" || !source) {
          return conflict("Only watch cards support this action.");
        }

        const call = source.action;
        const server = actionServer(source);
        const exact = payload(card);

        if ((destination ?? source.server) !== server) {
          return conflict("Confirm the destination service before applying this proposal.");
        }

        const unresolved = () =>
          conflict(
            "A previous delivery for this watch is unconfirmed. Check the destination before taking any further action.",
          );

        if (unresolvedIntent(card.rule)) {
          return unresolved();
        }

        const available = () =>
          host.active(card.rule, card.revision) && valid(source) && card.at + maxAge > Date.now();

        if (!call || !exact || card.until > Date.now() || !available()) {
          return conflict("The watch expired, paused or changed. Refresh the source.");
        }

        const fixed =
          call.field &&
          exact !== null &&
          !Array.isArray(exact) &&
          Schema.is(Schema.Record(Schema.String, Schema.Json))(exact)
            ? Object.fromEntries(Object.entries(exact).filter(([key]) => key !== call.field))
            : exact;

        const [read, digest, intent] = await Promise.all([
          observe(card.rule, source, () => available() && get(id)?.version === version).catch(
            () => undefined,
          ),
          sha256(JSON.stringify([server, call.tool, canonical(exact)])),
          sha256(
            JSON.stringify([
              server,
              call.tool,
              canonical(fixed),
              [
                source.server,
                source.read,
                canonical(Option.getOrUndefined(objectArgs(source.args)) ?? null),
              ],
            ]),
          ),
        ]);

        if (!read) {
          return conflict("Could not recheck the original. Nothing was sent.");
        }

        if (get(id)?.version !== version || !available()) {
          return conflict("Review the latest card before acting.");
        }

        const same = read.fingerprint === card.fingerprint;

        if (
          !same ||
          (source.ignore &&
            sql.exec("SELECT original FROM feed_cards WHERE id=?", id).one().original !==
              read.original)
        ) {
          save({
            ...next,
            status: "stale",
            result: same
              ? "An ignored source field changed. Approval compares the full result. Run the watch again before acting."
              : "Source changed. Run the watch again before acting.",
          });

          return response();
        }

        const attempted = {
          ...next,
          status: "unknown",
          result: "Awaiting confirmation. Check the destination before taking any further action.",
        } as const;

        const reservation = sql.exec(
          "INSERT OR IGNORE INTO feed_intents(rule,card,digest,intent) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM feed_intents WHERE digest=? OR intent=?)",
          card.rule,
          id,
          digest,
          intent,
          digest,
          intent,
        );

        if (!reservation.rowsWritten) {
          const orphan = sql
            .exec(
              "SELECT card FROM feed_intents WHERE (digest=? OR intent=?) AND NOT EXISTS(SELECT 1 FROM feed_cards WHERE id=feed_intents.card)",
              digest,
              intent,
            )
            .toArray()[0];

          if (orphan && !sending.has(String(orphan.card))) {
            sql.exec(
              "UPDATE feed_intents SET rule=?,card=? WHERE (digest=? OR intent=?) AND card=?",
              card.rule,
              id,
              digest,
              intent,
              orphan.card,
            );
            save({
              ...attempted,
              result:
                "A deleted watch attempted this request. Check delivery in History before proceeding.",
            });
            host.changed();
          }

          return unresolved();
        }

        save(attempted);
        await storage.sync();

        if (get(id)?.version !== attempted.version) {
          release(card.rule, id);

          return conflict("The watch changed before sending.");
        }

        if (
          latest(card.rule) !== id ||
          !available() ||
          !reserved(card.rule, id, digest, intent) ||
          otherIntent(card.rule, id, digest, intent)
        ) {
          save({
            ...attempted,
            version: attempted.version + 1,
            status: "stale",
            result: "The watch or access changed before the action. Nothing was sent.",
          });
          release(card.rule, id);

          return response();
        }

        sending.add(id);

        const result = await host
          .invoke(
            card.rule,
            server,
            call.tool,
            exact,
            source.audience ?? "main",
            call.revision,
            () =>
              get(id)?.version === attempted.version &&
              latest(card.rule) === id &&
              available() &&
              reserved(card.rule, id, digest, intent) &&
              !otherIntent(card.rule, id, digest, intent),
          )
          .catch(() => undefined)
          .finally(() => sending.delete(id));

        const ok = result?.ok && !result.isError;

        if (get(id)?.version === attempted.version) {
          save({
            ...attempted,
            version: attempted.version + 1,
            status: ok ? "applied" : "unknown",
            result: ok
              ? "Confirmed by " + server + " · " + result.text.slice(0, 800)
              : "Could not confirm delivery. Check the destination. No automatic retry.",
          });
        }

        if (ok) {
          release(card.rule, id);
        }

        break;
      }

      default:
        return conflict("Cannot restore this card.");
    }

    return response();
  };

  return {
    view,
    refreshable: (id: string) => {
      const [row] = sql
        .exec("SELECT data FROM feed_cards WHERE rule=? ORDER BY rowid DESC LIMIT 1", id)
        .toArray();

      if (!row) {
        return false;
      }

      const latest = cardOf(row.data);

      return (
        latest.status === "stale" || (latest.status === "open" && latest.at + maxAge <= Date.now())
      );
    },
    original: (id: string) => {
      const [row] = sql.exec("SELECT original FROM feed_cards WHERE id=?", id).toArray();

      return row ? Response.json(row.original) : conflict("Original unavailable.");
    },
    review,
    post,
    retire,
    valid,
    observe,
    record: async (target: string, prompt: string) => {
      const clean = prompt.trim();

      if (clean.length < 20 || clean.length > 4000) {
        return;
      }

      const id = await sha256(JSON.stringify([target, clean]));

      if (!sql.exec("SELECT 1 FROM sessions WHERE id=? AND settled=0", target).toArray().length) {
        return;
      }

      const now = Date.now();
      sql.exec("DELETE FROM feed_patterns WHERE last<?", now - maxAge * 5);
      sql.exec(
        "INSERT INTO feed_patterns(id,target,prompt,times,last) VALUES(?,?,'',1,?) ON CONFLICT(id) DO UPDATE SET times=times+1,last=excluded.last,prompt=CASE WHEN times>=2 THEN ? ELSE '' END WHERE last<? AND hidden=0",
        id,
        target,
        now,
        clean,
        now - 20 * 3_600_000,
      );
      sql.exec(
        "DELETE FROM feed_patterns WHERE id NOT IN (SELECT id FROM feed_patterns ORDER BY last DESC LIMIT 500)",
      );
      const [row] = sql.exec("SELECT times FROM feed_patterns WHERE id=?", id).toArray();

      if (Number(row?.times) >= 3) {
        host.changed();
      }
    },
    clear: (target: string) => {
      sql.exec("DELETE FROM feed_patterns WHERE target=?", target);
    },
    next: () => Number(sql.exec("SELECT min(wake) AS at FROM feed_cards").one().at ?? Infinity),
    wake: (now: number) => {
      if (sql.exec("UPDATE feed_cards SET wake=NULL WHERE wake<=?", now).rowsWritten) {
        host.changed();
      }
    },
  };
};
