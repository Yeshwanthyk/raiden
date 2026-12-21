import { describe, expect, it } from "vitest";
import { parseFinding } from "./check.ts";

describe("parseFinding", () => {
  it("accepts QUIET", () => {
    expect(parseFinding("QUIET", true)).toStrictEqual({ kind: "quiet" });
    expect(parseFinding("  QUIET\n", false)).toStrictEqual({ kind: "quiet" });
  });

  it("parses watch JSON with context, diff and draft blocks plus cta", () => {
    const text = JSON.stringify({
      title: "Glass issue moved",
      body: "Thanks for the update. I will keep the rollout on track.",
      source: "source-1",
      cta: "Apply changes",
      blocks: [
        { kind: "context", label: "GLASS-412 Pricing page for launch", sublabel: "Linear issue" },
        {
          kind: "diff",
          rows: [
            { label: "Assignee", from: "Alice", to: "Bob" },
            { label: "Status", from: "Todo", to: "In Progress" },
            { label: "Priority", from: "Low", to: "Urgent" },
            { label: "Due", to: "Friday" },
          ],
        },
        {
          kind: "draft",
          label: "Comment",
          field: "body",
          text: "Thanks for the update. I will keep the rollout on track.",
          status: "Draft, not posted",
        },
      ],
    });

    expect(parseFinding(text, true)).toStrictEqual({
      kind: "ok",
      title: "Glass issue moved",
      body: "Thanks for the update. I will keep the rollout on track.",
      source: "source-1",
      cta: "Apply changes",
      blocks: [
        { kind: "context", label: "GLASS-412 Pricing page for launch", sublabel: "Linear issue" },
        {
          kind: "diff",
          rows: [
            { label: "Assignee", from: "Alice", to: "Bob" },
            { label: "Status", from: "Todo", to: "In Progress" },
            { label: "Priority", from: "Low", to: "Urgent" },
            { label: "Due", to: "Friday" },
          ],
        },
        {
          kind: "draft",
          label: "Comment",
          field: "body",
          text: "Thanks for the update. I will keep the rollout on track.",
          status: "Draft, not posted",
        },
      ],
    });
  });

  it("parses check JSON with metrics and list blocks", () => {
    const text = JSON.stringify({
      title: "Two PRs need review",
      body: "Two open PRs are waiting on review and CI is green.",
      source: "session-2",
      blocks: [
        {
          kind: "metrics",
          items: [
            { label: "Open PRs", value: "2", tone: "warn" },
            { label: "Green CI", value: "2", tone: "good" },
          ],
        },
        {
          kind: "list",
          heading: "Waiting on review",
          items: [
            {
              id: "17",
              title: "Add pricing page",
              meta: "Alice · 12m",
              status: "open",
              url: "https://github.com/acme/web/pull/17",
            },
            {
              id: "18",
              title: "Fix billing copy",
              meta: "Bob · 30m",
              status: "open",
            },
          ],
        },
      ],
    });

    expect(parseFinding(text, false)).toStrictEqual({
      kind: "ok",
      title: "Two PRs need review",
      body: "Two open PRs are waiting on review and CI is green.",
      source: "session-2",
      blocks: [
        {
          kind: "metrics",
          items: [
            { label: "Open PRs", value: "2", tone: "warn" },
            { label: "Green CI", value: "2", tone: "good" },
          ],
        },
        {
          kind: "list",
          heading: "Waiting on review",
          items: [
            {
              id: "17",
              title: "Add pricing page",
              meta: "Alice · 12m",
              status: "open",
              url: "https://github.com/acme/web/pull/17",
            },
            {
              id: "18",
              title: "Fix billing copy",
              meta: "Bob · 30m",
              status: "open",
            },
          ],
        },
      ],
    });
  });

  it("parses markdown-fenced JSON without blocks and leaves blocks undefined", () => {
    const text = '```json\n{"title":"Plain title","body":"Plain body","source":"source-3"}\n```';

    expect(parseFinding(text, true)).toStrictEqual({
      kind: "ok",
      title: "Plain title",
      body: "Plain body",
      source: "source-3",
    });
  });

  it("rejects invalid JSON and invalid blocks", () => {
    expect(parseFinding("not json", true)).toStrictEqual({ kind: "invalid" });
    expect(parseFinding('{"title":"Missing body"}', false)).toStrictEqual({ kind: "invalid" });
    expect(
      parseFinding(
        JSON.stringify({
          title: "Bad blocks",
          body: "Body text",
          source: "source-4",
          blocks: [{ kind: "context", label: "" }],
        }),
        false,
      ),
    ).toStrictEqual({ kind: "invalid" });
    expect(
      parseFinding(
        JSON.stringify({
          title: "Empty blocks",
          body: "Body text",
          source: "source-4",
          blocks: [],
        }),
        false,
      ),
    ).toStrictEqual({ kind: "invalid" });
  });
});
