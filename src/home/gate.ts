import { createInlineCodemodeSandbox } from "@earendil-works/pi-codemode/cloudflare";
import { Option, Schema } from "effect";
import { sha256 } from "../core/sha256.ts";
import type { Automation } from "../protocol/automation.ts";
import type { Row } from "../protocol/home.ts";
import { Ui } from "../session/state.ts";

type Snapshot = {
  facts: string;
  sessions: ReadonlyArray<Pick<Row, "id" | "ui">>;
};

type Decision = { key?: string } | { quiet: string } | { error: string };

const output = Schema.decodeUnknownOption(
  Schema.Struct({
    wakeAgent: Schema.Boolean,
    key: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(512))),
  }),
);

const commits = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        sha: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u)),
      }),
    ),
  ),
);

const projectHead = async (repo: string | null, token: string | null) => {
  if (!repo || !token) {
    return { error: "Connect GitHub and select a project to check for commits." };
  }

  const response = await fetch(`https://api.github.com/repos/${repo}/commits?per_page=1`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "raiden",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });

  const found = commits(await response.text());
  const sha = Option.isSome(found) ? found.value[0]?.sha : undefined;

  return response.ok && sha
    ? { key: sha }
    : { error: "Could not read the default branch. Check GitHub access." };
};

const custom = async (code: string, facts: string) => {
  const sandbox = createInlineCodemodeSandbox({
    memoryLimitBytes: 4 * 1024 * 1024,
    interruptBudget: 1000,
  });

  const control = new AbortController();

  try {
    const result = await sandbox.start(
      `const facts = JSON.parse(${JSON.stringify(facts)});\n${code}`,
      {
        startedAt: 0,
        seed: 1,
        signal: control.signal,
        timeoutMs: 1000,
        onCall: () => control.abort(),
      },
    ).result;

    if (!result.ok) {
      return { error: `Custom gate failed (${result.error.kind}). Check the JavaScript.` };
    }

    const decision = output(
      Schema.is(Schema.Boolean)(result.value) ? { wakeAgent: result.value } : result.value,
    );

    if (Option.isNone(decision)) {
      return {
        error: "Custom gate must return a boolean or an object with a boolean wakeAgent field.",
      };
    }

    const { wakeAgent, key } = decision.value;

    if (!wakeAgent) {
      return { quiet: "Custom gate returned false." };
    }

    return key ? { key: await sha256(key) } : {};
  } finally {
    await sandbox.close();
  }
};

export const evaluateGate: (
  rule: Automation,
  target: Row,
  snapshot: () => Snapshot | string,
  token: () => string | null,
) => Promise<Decision> = async (rule, target, snapshot, token) => {
  try {
    if (rule.gate === "commits") {
      return await projectHead(target.repo, token());
    }

    const state = snapshot();

    if (Schema.is(Schema.String)(state)) {
      return { error: state };
    }

    if (rule.gate === "custom") {
      return await custom(rule.gateCode ?? "", state.facts);
    }

    if (rule.gate === "failures") {
      const errors = state.sessions.flatMap(({ id, ui }) =>
        Ui.guards.error(ui) ? [{ id, ui }] : [],
      );

      return errors.length
        ? { key: await sha256(JSON.stringify(errors)) }
        : { quiet: "No failing sessions." };
    }

    return { key: await sha256(state.facts) };
  } catch {
    return { error: "Gate failed or timed out. No model was called." };
  }
};
