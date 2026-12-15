import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Parameters<RuleTester["run"]>[1];

type Create = NonNullable<Rule["create"]>;

type Visitor = ReturnType<Create>;

type NodeOf<K extends string> = Parameters<NonNullable<Visitor[K]>>[0];

const staticKey = (node: NodeOf<"MemberExpression" | "Property">) => {
  const key = node.type === "MemberExpression" ? node.property : node.key;

  if (!node.computed && key.type === "Identifier") {
    return key.name;
  }

  return key.type === "Literal" ? String(key.value) : undefined;
};

const memberPath = (node: NodeOf<"MemberExpression">) => {
  const key = staticKey(node);

  return node.object.type === "Identifier" && key !== undefined
    ? ([node.object.name, key] as const)
    : undefined;
};

const rule: (description: string, create: Create) => Rule = (description, create) => ({
  meta: { type: "problem", docs: { description } },
  create,
});

const explicitExports = rule("Name application exports explicitly", (context) => ({
  Program(node) {
    const names = new Set<string>();

    for (const statement of node.body) {
      if (statement.type === "ExportAllDeclaration") {
        const name = statement.source.value.slice("#nitro/".length);

        const native =
          statement.source.value.startsWith("#nitro/") &&
          context.filename.split("/").at(-1) === `${name}.nitro.ts` &&
          node.body.some(
            (entry) =>
              entry.type === "ExportNamedDeclaration" &&
              entry.declaration?.type === "ClassDeclaration" &&
              entry.declaration.declare &&
              entry.declaration.id?.name === name,
          );

        if (!native) {
          context.report({
            node: statement,
            message: "Name the exports to keep this module's public API explicit.",
          });
        }
      }

      if (statement.type === "ExportNamedDeclaration") {
        for (const specifier of statement.specifiers) {
          const key = specifier.exported;
          const name = key.type === "Identifier" ? key.name : key.value;
          const kind = statement.exportKind === "type" ? "type" : specifier.exportKind;
          const id = `${kind}:${name}`;

          if (names.has(id)) {
            context.report({ node: specifier, message: `Duplicate export of ${name}.` });
          }

          names.add(id);
        }
      }
    }
  },
}));

const noEffectRun = rule("Run Effects only at a host boundary", (context) => ({
  MemberExpression(node) {
    const path = memberPath(node);

    if (path?.[0] === "Effect" && path[1].startsWith("run")) {
      context.report({
        node,
        message: `Effect.${path[1]} runs an Effect outside a host boundary. Return the Effect, or add this file to the boundary list in oxlint.config.ts if it is the host's entrypoint.`,
      });
    }
  },
}));

const noJsonParse = rule("Decode JSON text with Schema", (context) => ({
  MemberExpression(node) {
    const path = memberPath(node);

    if (path?.[0] === "JSON" && path[1] === "parse") {
      context.report({
        node,
        message:
          "JSON.parse returns an unchecked value. Decode with Schema.decodeUnknown*(Schema.fromJsonString(X)).",
      });
    }
  },
}));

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

const impureCalls = new Set(["fetch", "setTimeout", "setInterval", "queueMicrotask"]);
const globalObjects = new Set(["globalThis", "self", "window"]);

type Expression = NodeOf<"MemberExpression">["object"];

const globalName: (node: Expression) => string | undefined = (node) => {
  if (node.type === "Identifier") {
    return node.name;
  }

  if (node.type !== "MemberExpression") {
    return undefined;
  }

  const path = memberPath(node);

  return path !== undefined && globalObjects.has(path[0]) ? path[1] : undefined;
};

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
      const key = staticKey(node);

      if (key === undefined) {
        return;
      }

      const name = globalName(node.object);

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

      const name = globalName(node.init);

      if (name === undefined || !impure.has(name)) {
        return;
      }

      const members = impure.get(name);

      for (const property of node.id.properties) {
        const key = property.type === "Property" ? staticKey(property) : undefined;

        if (members === undefined || key === undefined || members.has(key)) {
          report(node, `${name}.${key ?? "*"}`);

          return;
        }
      }
    },
    NewExpression(node) {
      if (globalName(node.callee) === "Date" && node.arguments.length === 0) {
        report(node, "new Date()");
      }
    },
    CallExpression(node) {
      const name = globalName(node.callee);

      if (name !== undefined && impureCalls.has(name)) {
        report(node, name);
      }
    },
  };
});

const PROXY_TOKENS = new Map([
  [
    "tokenForProxy",
    "tokenForProxy hands out the GitHub token. Only src/github/proxy.ts calls it; a Session reaches GitHub through the GithubProxy binding.",
  ],
  [
    "mcpForProxy",
    "mcpForProxy hands out an MCP server's token. Only src/mcp/proxy.ts calls it; a Session reaches MCP servers through the McpProxy binding.",
  ],
]);

const noProxyToken = rule("Only the proxies read vault tokens", (context) => ({
  MemberExpression(node) {
    const name = staticKey(node);

    const message = name === undefined ? undefined : PROXY_TOKENS.get(name);

    if (message !== undefined) {
      context.report({ node, message });
    }
  },
  ObjectPattern(node) {
    for (const property of node.properties) {
      const name = property.type === "Property" ? staticKey(property) : undefined;
      const message = name === undefined ? undefined : PROXY_TOKENS.get(name);

      if (message !== undefined) {
        context.report({ node: property, message });
      }
    }
  },
}));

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
    "no-comments": noComments,
    "explicit-exports": explicitExports,
    "no-effect-run": noEffectRun,
    "no-json-parse": noJsonParse,
    "no-type-assertion": noTypeAssertion,
    "no-throw-in-generator": noThrowInGenerator,
    "pure-fold": pureFold,
    "no-proxy-token": noProxyToken,
  },
};
