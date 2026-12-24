import type { Expression, NodeOf, SourceCode } from "./ast.ts";
import { binding, globalName, origin, rule, staticKey } from "./ast.ts";

const effectObject = (source: SourceCode, expression: Expression) => {
  const node = origin(source, expression);

  if (node.type === "Identifier") {
    const def = binding(source, node);

    if (!def) {
      return node.name === "Effect";
    }

    if (def.parent?.type !== "ImportDeclaration") {
      return false;
    }

    if (def.node.type === "ImportNamespaceSpecifier") {
      return def.parent.source.value === "effect/Effect";
    }

    return (
      def.parent.source.value === "effect" &&
      def.node.type === "ImportSpecifier" &&
      def.node.imported.type === "Identifier" &&
      def.node.imported.name === "Effect"
    );
  }

  if (
    node.type === "MemberExpression" &&
    staticKey(source, node) === "Effect" &&
    node.object.type === "Identifier"
  ) {
    const def = binding(source, node.object);

    return (
      def?.node.type === "ImportNamespaceSpecifier" &&
      def.parent?.type === "ImportDeclaration" &&
      def.parent.source.value === "effect"
    );
  }

  return false;
};

export const noEffectRun = rule("Run Effects only at a host boundary", (context) => {
  const report = (node: NodeOf<"Property" | "MemberExpression" | "ImportSpecifier">) =>
    context.report({
      node,
      message: "Return the Effect to the host runtime instead of running it here.",
    });

  return {
    ImportDeclaration(node) {
      if (node.source.value !== "effect/Effect" || node.importKind === "type") {
        return;
      }

      for (const part of node.specifiers) {
        if (
          part.type === "ImportSpecifier" &&
          part.importKind !== "type" &&
          part.imported.type === "Identifier" &&
          part.imported.name.startsWith("run")
        ) {
          report(part);
        }
      }
    },
    MemberExpression(node) {
      if (
        staticKey(context.sourceCode, node)?.startsWith("run") &&
        effectObject(context.sourceCode, node.object)
      ) {
        report(node);
      }
    },
    VariableDeclarator(node) {
      if (
        node.id.type === "ObjectPattern" &&
        node.init &&
        effectObject(context.sourceCode, node.init)
      ) {
        for (const p of node.id.properties) {
          if (p.type === "Property" && staticKey(context.sourceCode, p)?.startsWith("run")) {
            report(p);
          }
        }
      }
    },
  };
});

export const noJsonParse = rule("Decode JSON text with Schema", (context) => {
  const report = (node: NodeOf<"Property" | "MemberExpression">) =>
    context.report({
      node,
      message:
        "JSON.parse returns an unchecked value. Decode with Schema.decodeUnknown*(Schema.fromJsonString(X)).",
    });

  return {
    MemberExpression(node) {
      if (
        staticKey(context.sourceCode, node) === "parse" &&
        globalName(context.sourceCode, node.object) === "JSON"
      ) {
        report(node);
      }
    },
    VariableDeclarator(node) {
      if (
        node.id.type === "ObjectPattern" &&
        node.init &&
        globalName(context.sourceCode, node.init) === "JSON"
      ) {
        for (const p of node.id.properties) {
          if (p.type === "Property" && staticKey(context.sourceCode, p) === "parse") {
            report(p);
          }
        }
      }
    },
  };
});
