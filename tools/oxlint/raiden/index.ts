import { globalName, globalObjects, rule, staticKey } from "./ast.ts";
import type { NodeOf } from "./ast.ts";
import { noDirectFetch, noAsyncTransaction, sessionProxy, noProxyToken } from "./boundaries.ts";
import { browserImports } from "./imports.ts";
import { noEffectRun, noJsonParse } from "./decode.ts";

const noTypeAssertion = rule("No type assertions", (context) => {
  const report = (node: NodeOf<"TSAsExpression"> | NodeOf<"TSTypeAssertion">) =>
    context.report({
      node,
      message:
        "A type assertion hides the real type. Decode with Schema, narrow with a guard, or fix the type.",
    });

  return {
    TSAsExpression(node) {
      const annotation = node.typeAnnotation;

      const isConst =
        annotation.type === "TSTypeReference" &&
        annotation.typeName.type === "Identifier" &&
        annotation.typeName.name === "const";

      if (!isConst) {
        report(node);
      }
    },
    TSTypeAssertion: report,
  };
});

const noThrowInGenerator = rule("No throw inside a generator", (context) => {
  const generators: Array<boolean> = [];

  const enter = (node: { readonly generator?: boolean }) =>
    generators.push(node.generator === true);

  const exit = () => generators.pop();

  return {
    FunctionDeclaration: enter,
    "FunctionDeclaration:exit": exit,
    FunctionExpression: enter,
    "FunctionExpression:exit": exit,
    ArrowFunctionExpression: enter,
    "ArrowFunctionExpression:exit": exit,
    ThrowStatement(node) {
      if (generators.at(-1) === true) {
        context.report({
          node,
          message:
            "A throw inside Effect.gen becomes a defect. Fail in the typed channel: `return yield* new SomeError(...)`.",
        });
      }
    },
  };
});

const impure = new Map([
  ["Date", new Set(["now"])],
  ["Math", new Set(["random"])],
  ["performance", new Set(["now"])],
  ["crypto", undefined],
  ["console", undefined],
]);

const impureCalls = new Set([
  "Date",
  "fetch",
  "setTimeout",
  "setInterval",
  "queueMicrotask",
  "requestAnimationFrame",
  "setImmediate",
]);

const pureFold = rule("The fold is pure", (context) => {
  const report = (
    node: NodeOf<"MemberExpression" | "NewExpression" | "CallExpression" | "VariableDeclarator">,
    what: string,
  ) =>
    context.report({
      node,
      message: `${what} is impure. The fold takes time from each event's \`at\` and does no I/O.`,
    });

  return {
    MemberExpression(node) {
      const key = staticKey(context.sourceCode, node);

      if (key === undefined) {
        return;
      }

      const name = globalName(context.sourceCode, node.object);

      if (name === undefined || !impure.has(name)) {
        return;
      }

      const members = impure.get(name);

      if (members === undefined || members.has(key)) {
        report(node, `${name}.${key}`);
      }
    },
    VariableDeclarator(node) {
      if (node.id.type !== "ObjectPattern" || node.init === null) {
        return;
      }

      const name = globalName(context.sourceCode, node.init);

      if (name === undefined || (!impure.has(name) && !globalObjects.has(name))) {
        return;
      }

      const members = globalObjects.has(name) ? impureCalls : impure.get(name);

      for (const property of node.id.properties) {
        const key =
          property.type === "Property" ? staticKey(context.sourceCode, property) : undefined;

        if (members === undefined || key === undefined || members.has(key)) {
          report(node, `${name}.${key ?? "*"}`);

          return;
        }
      }
    },
    NewExpression(node) {
      if (globalName(context.sourceCode, node.callee) === "Date" && node.arguments.length === 0) {
        report(node, "new Date()");
      }
    },
    CallExpression(node) {
      const name = globalName(context.sourceCode, node.callee);

      if (name !== undefined && impureCalls.has(name)) {
        report(node, name);
      }
    },
  };
});

const SUPPRESSION =
  /^(?:(?:eslint|oxlint)-(?:disable|enable)(?:-next-line|-line)?(?:\s|$)|@ts-(?:expect-error|ignore|nocheck)(?:\s|$)|(?:c8|v8|istanbul)\s+ignore\b|nosemgrep(?:\s|:|$))/iu;

const KEEP_COMMENT = [
  /^(?:SPDX-License-Identifier:|@license\b)/mu,
  /^(?:prettier|oxfmt)-ignore(?:-start|-end)?(?:\s|$)/u,
  /^(?:@|#)__(?:PURE|NO_SIDE_EFFECTS|INLINE|NOINLINE)__$/u,
  /^@vite-ignore$/u,
  /^(?:@jsx|@jsxFrag|@jsxImportSource|@jsxRuntime)\s+\S/u,
  /^\/\s*<(?:reference|amd-module|amd-dependency)\s/u,
  /^#\s*source(?:Mapping)?URL=/u,
  /^https?:\/\/\S+$/u,
];

const noComments = rule("No prose comments or lint/type suppressions", (context) => ({
  Program() {
    for (const comment of context.sourceCode.getAllComments()) {
      if (comment.type === "Shebang") {
        continue;
      }

      const value = comment.value
        .replace(/^!/u, "")
        .replaceAll(/^\s*\*\s?/gmu, "")
        .trim();

      if (SUPPRESSION.test(value)) {
        context.report({
          loc: comment.loc,
          message:
            "Suppression comments hide bugs instead of fixing them. Fix the underlying code or types instead.",
        });
        continue;
      }

      if (KEEP_COMMENT.some((pattern) => pattern.test(value))) {
        continue;
      }

      context.report({
        loc: comment.loc,
        message:
          "No comments in source code. Rename, extract, or type the code so it explains itself; put rationale in docs/ or the PR.",
      });
    }
  },
}));

export default {
  meta: { name: "raiden" },
  rules: {
    "browser-imports": browserImports,
    "no-direct-fetch": noDirectFetch,
    "no-async-transaction": noAsyncTransaction,
    "session-proxy": sessionProxy,
    "no-comments": noComments,
    "no-effect-run": noEffectRun,
    "no-json-parse": noJsonParse,
    "no-type-assertion": noTypeAssertion,
    "no-throw-in-generator": noThrowInGenerator,
    "pure-fold": pureFold,
    "no-proxy-token": noProxyToken,
  },
};
