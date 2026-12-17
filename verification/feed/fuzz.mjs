import assert from "node:assert/strict";
import { fixture, request } from "./storage.mjs";
import { Schema } from "effect";

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ id: Schema.String, version: Schema.Number, action: Schema.String }),
  ),
);

export const fuzz = async (data) => {
  const env = fixture();

  try {
    const text = data.toString("utf8");
    const response = await env.feed.review(request(text));
    assert([200, 409].includes(response.status));
    const [card] = env.feed.view().cards;

    if (response.status === 409) {
      assert.equal(card.version, 1);
      assert.equal(env.writes.length, 0);
    }

    if (response.status === 200) {
      const parsed = decode(text);
      const sent = parsed.action === "apply";

      if (parsed.action !== "dismiss") {
        assert.equal(parsed.id, "card");
        assert.equal(parsed.version, 1);
        assert(
          ["apply", "save", "done", "later", "restore", "useful", "noise"].includes(parsed.action),
        );
      }

      if (parsed.action === "save") {
        assert(card.draft.trim());

        const saved = await env
          .open()
          .review(request('{"id":"card","action":"apply","version":2}'));

        assert.equal(saved.status, 200);
        assert.equal(env.writes.length, 1);
        assert.equal(env.writes[0].body, card.draft);

        return;
      }

      if (sent) {
        assert.equal(card.status, "applied");
        assert.equal((await env.open().review(request(text))).status, 409);
      }

      assert.deepEqual(env.writes, sent ? [{ to: "test", body: "Original" }] : []);
    }
  } finally {
    env.close();
  }
};
