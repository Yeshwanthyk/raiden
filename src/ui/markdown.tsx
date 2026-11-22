import { mountAsync } from "pele/lazy";
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import type { Components, ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";

type Element = NonNullable<ExtraProps["node"]>;

type ElementContent = Element["children"][number];

const Diagram = ({ source }: { source: string }) => {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = host.current;

    if (element === null) {
      return;
    }

    let gone = false;
    let mounted: { destroy(): void } | undefined;

    setFailed(false);
    void mountAsync(element, source, { onError: () => setFailed(true) }).then(
      (done) => {
        if (gone) {
          done.destroy();

          return;
        }

        mounted = done;

        if (done.error !== undefined) {
          setFailed(true);
        }
      },
      () => setFailed(true),
    );

    return () => {
      gone = true;
      mounted?.destroy();
    };
  }, [source]);

  return (
    <figure className="diagram" data-failed={failed ? "true" : undefined}>
      <div ref={host} hidden={failed} />
      {failed ? (
        <>
          <figcaption>Couldn&rsquo;t draw this diagram</figcaption>
          <pre>
            <code>{source}</code>
          </pre>
        </>
      ) : null}
    </figure>
  );
};

const textOf: (nodes: ReadonlyArray<ElementContent>) => string = (nodes) =>
  nodes.map(textIn).join("");

const textIn = (node: ElementContent) => {
  if (node.type === "text") {
    return node.value;
  }

  return node.type === "element" ? textOf(node.children) : "";
};

const mermaidIn = (pre: Element | undefined) => {
  const code = pre?.children[0];

  if (code?.type !== "element" || code.tagName !== "code") {
    return undefined;
  }

  const classes = code.properties.className;

  return Array.isArray(classes) && classes.includes("language-mermaid")
    ? textOf(code.children).replace(/\n$/, "")
    : undefined;
};

const components = (drawing: boolean) =>
  ({
    a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
    pre: ({ node, ...props }) => {
      const source = drawing ? mermaidIn(node) : undefined;

      return source === undefined ? <pre {...props} /> : <Diagram source={source} />;
    },
  }) satisfies Components;

const drawn = components(true);

const typed = components(false);

/** Renders a reply as GitHub Markdown without raw HTML; ```mermaid blocks are drawn by pele once the reply stops streaming. */
export const Markdown = ({ text, streaming = false }: { text: string; streaming?: boolean }) => (
  <ReactMarkdown remarkPlugins={[remarkGfm]} components={streaming ? typed : drawn}>
    {text}
  </ReactMarkdown>
);
