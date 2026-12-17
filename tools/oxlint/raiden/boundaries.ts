import { resolve, sep } from "node:path";
import type { Argument, NodeOf, SourceCode } from "./ast.ts";
import { binding, globalName, globalObjects, origin, rule, staticKey } from "./ast.ts";
import { localModule, moduleLoads } from "./imports.ts";

const fileOf = (filename: string) => resolve(filename).split(sep).join("/");

const proxyMethods = new Map([
  ["tokenForProxy", "github"],
  ["mcpForProxy", "mcp"],
  ["callMcp", "mcp"],
]);

export const noProxyToken = rule(
  "Only the matching proxy may use privileged Home RPCs",
  (context) => {
    const file = fileOf(context.filename);

    const check = (node: NodeOf<"MemberExpression" | "Property">) => {
      const name = staticKey(context.sourceCode, node);
      const owner = name && proxyMethods.get(name);

      if (owner && !file.endsWith(`/src/${owner}/proxy.ts`)) {
        const proxy = owner === "github" ? "GithubProxy" : "McpProxy";

        context.report({
          node,
          message: `Only src/${owner}/proxy.ts may access ${name}. Use the session-bound ${proxy}.`,
        });
      }
    };

    return {
      ...moduleLoads(context.sourceCode, (node, spec) => {
        if (!file.endsWith("/src/worker.ts") && localModule(file, spec) === "mcp/proxy") {
          context.report({
            node,
            message:
              "Only the Worker may load the owner MCP entrypoint. Bind McpProxy with the current session ID.",
          });
        }
      }),
      MemberExpression: check,
      ObjectPattern(node) {
        for (const property of node.properties) {
          if (property.type === "Property") {
            check(property);
          }
        }
      },
    };
  },
);

const argument = (source: SourceCode, arg: Argument | undefined) =>
  arg && arg.type !== "SpreadElement" ? origin(source, arg) : undefined;

const field = (source: SourceCode, arg: Argument | undefined, key: string) => {
  const value = argument(source, arg);

  if (value?.type !== "ObjectExpression") {
    return undefined;
  }

  const last = value.properties.findLast(
    (p) =>
      p.type === "SpreadElement" ||
      staticKey(source, p) === key ||
      staticKey(source, p) === undefined,
  );

  return last?.type === "Property" && staticKey(source, last) === key ? last.value : undefined;
};

const missingSession = (source: SourceCode, arg: Argument | undefined) => {
  const value = argument(source, arg);

  return (
    !value ||
    value.type === "Literal" ||
    (value.type === "TemplateLiteral" && !value.expressions.length) ||
    (value.type === "Identifier" && value.name === "undefined") ||
    (value.type === "UnaryExpression" && value.operator === "void")
  );
};

export const sessionProxy = rule("Bind session calls to a session identity", (context) => ({
  CallExpression(node) {
    if (node.callee.type !== "MemberExpression") {
      return;
    }

    const name = staticKey(context.sourceCode, node.callee);
    const [first] = node.arguments;

    if (name === "mcpTools" || name === "watchSources") {
      if (missingSession(context.sourceCode, first)) {
        context.report({
          node,
          message: `Pass the current session to ${name} to scope tool discovery.`,
        });
      }
    } else if (name === "GithubProxy" || name === "McpProxy") {
      const props = field(context.sourceCode, first, "props");
      const session = field(context.sourceCode, props, "session");

      if (missingSession(context.sourceCode, session)) {
        context.report({
          node,
          message: `Bind ${name} with { props: { session } } using the current session ID.`,
        });
      }
    }
  },
}));

export const noDirectFetch = rule(
  "Route HTTP through the protocol client or a scoped binding",
  (context) => {
    const report = (node: NodeOf<"Identifier" | "Property" | "MemberExpression">) =>
      context.report({
        node,
        message: "Use the protocol client in the UI or an injected fetch binding in Session.",
      });

    return {
      Identifier(node) {
        if (node.name !== "fetch" || node.parent.type === "TSTypeQuery") {
          return;
        }

        const ref = context.sourceCode.getScope(node).references.find((r) => r.identifier === node);

        if (ref && !ref.resolved?.defs.length) {
          report(node);
        }
      },
      MemberExpression(node) {
        if (
          staticKey(context.sourceCode, node) === "fetch" &&
          globalObjects.has(globalName(context.sourceCode, node.object) ?? "")
        ) {
          report(node);
        }
      },
      VariableDeclarator(node) {
        if (
          node.id.type === "ObjectPattern" &&
          node.init &&
          globalObjects.has(globalName(context.sourceCode, node.init) ?? "")
        ) {
          for (const p of node.id.properties) {
            if (p.type === "Property" && staticKey(context.sourceCode, p) === "fetch") {
              report(p);
            }
          }
        }
      },
    };
  },
);

export const noAsyncTransaction = rule(
  "SQLite transactionSync callbacks must be synchronous",
  (context) => ({
    CallExpression(node) {
      if (
        node.callee.type !== "MemberExpression" ||
        staticKey(context.sourceCode, node.callee) !== "transactionSync"
      ) {
        return;
      }

      const [arg] = node.arguments;

      if (!arg || arg.type === "SpreadElement") {
        return;
      }

      const value = origin(context.sourceCode, arg);
      const fn = value.type === "Identifier" ? binding(context.sourceCode, value)?.node : value;

      if (
        (fn?.type === "ArrowFunctionExpression" ||
          fn?.type === "FunctionExpression" ||
          fn?.type === "FunctionDeclaration") &&
        (fn.async || fn.generator)
      ) {
        context.report({
          node: arg,
          message:
            "transactionSync cannot await a promise or iterate a generator. Complete asynchronous work before entering the transaction.",
        });
      }
    },
  }),
);
