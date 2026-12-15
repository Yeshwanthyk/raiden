import { Predicate } from "effect";
import { useEffect, useMemo, useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { NativeWebView } from "app-raidenwebview";
import type { Line } from "../../../src/protocol/conversation.ts";
import { fileFullUrl, visualSource } from "../../../src/protocol/client.ts";
import type { Endpoint, Origin } from "../../../src/protocol/client.ts";
import { errorMessage, openExternalUrl, writeClipboard } from "../auth.ts";
import { hairlineRing, Pressable } from "../theme.tsx";
import type { Theme } from "../theme.tsx";

type Block =
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "code"; readonly lang: string; readonly code: string }
  | {
      readonly kind: "table";
      readonly headers: ReadonlyArray<string>;
      readonly rows: ReadonlyArray<ReadonlyArray<string>>;
    }
  | { readonly kind: "quote"; readonly text: string }
  | { readonly kind: "list"; readonly items: ReadonlyArray<string> }
  | { readonly kind: "rule" }
  | { readonly kind: "paragraph"; readonly text: string };

type ExtractedLink = { readonly label: string; readonly url: string };

const MD_LINK = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gu;
const BARE_URL = /https?:\/\/[^\s)<>]+/gu;
const TABLE_SEP = /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?$/u;
const INITIAL_CODE_LINES = 60;

const splitTableRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split("|")
    .map((cell) => cell.trim());

const parseBlocks = (raw: string) => {
  const lines = raw.replaceAll("\r\n", "\n").split("\n");
  const out: Array<Block> = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (trimmed === "") {
      i += 1;
      continue;
    }

    const fence = /^```([^\s`]*)/u.exec(trimmed);

    if (fence !== null) {
      const lang = (fence[1] ?? "").trim();
      const body: Array<string> = [];

      i += 1;

      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        body.push(lines[i] ?? "");
        i += 1;
      }

      if (i < lines.length) {
        i += 1;
      }

      out.push({ kind: "code", lang, code: body.join("\n") });
      continue;
    }

    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      TABLE_SEP.test((lines[i + 1] ?? "").trim())
    ) {
      const headers = splitTableRow(trimmed);
      const rows: Array<ReadonlyArray<string>> = [];

      i += 2;

      while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim() !== "") {
        rows.push(splitTableRow(lines[i] ?? ""));
        i += 1;
      }

      out.push({ kind: "table", headers, rows });
      continue;
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/u.test(trimmed)) {
      out.push({ kind: "rule" });
      i += 1;
      continue;
    }

    const heading = /^(#{1,4})\s+(.+)$/u.exec(trimmed);

    if (heading !== null) {
      out.push({
        kind: "heading",
        level: (heading[1] ?? "#").length,
        text: (heading[2] ?? "").trim(),
      });
      i += 1;
      continue;
    }

    if (trimmed.startsWith("> ")) {
      const quoteLines: Array<string> = [];

      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/u, ""));
        i += 1;
      }

      out.push({ kind: "quote", text: quoteLines.join("\n") });
      continue;
    }

    if (/^(?:[-*+]|\d+[.)])\s+/u.test(trimmed)) {
      const items: Array<string> = [];

      while (i < lines.length && /^(?:[-*+]|\d+[.)])\s+/u.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^(?:[-*+]|\d+[.)])\s+/u, ""));
        i += 1;
      }

      out.push({ kind: "list", items });
      continue;
    }

    const para: Array<string> = [line];

    i += 1;

    while (i < lines.length) {
      const next = (lines[i] ?? "").trim();

      if (
        next === "" ||
        next.startsWith("```") ||
        /^#{1,4}\s+/u.test(next) ||
        next.startsWith("> ") ||
        /^(?:[-*+]|\d+[.)])\s+/u.test(next) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/u.test(next) ||
        (next.includes("|") && i + 1 < lines.length && TABLE_SEP.test((lines[i + 1] ?? "").trim()))
      ) {
        break;
      }

      para.push(lines[i] ?? "");
      i += 1;
    }

    out.push({ kind: "paragraph", text: para.join("\n") });
  }

  return out;
};

const extractLinks = (text: string) => {
  const seen = new Set<string>();
  const out: Array<ExtractedLink> = [];

  for (const match of text.matchAll(MD_LINK)) {
    const label = (match[1] ?? "").trim();
    const url = (match[2] ?? "").trim();

    if (url !== "" && !seen.has(url)) {
      seen.add(url);
      out.push({ label: label || url.replace(/^https?:\/\//u, ""), url });
    }
  }

  for (const match of text.matchAll(BARE_URL)) {
    const url = (match[0] ?? "").trim().replace(/[.,;:!?]+$/u, "");

    if (url !== "" && !seen.has(url)) {
      seen.add(url);
      out.push({ label: url.replace(/^https?:\/\//u, ""), url });
    }
  }

  return out;
};

const formatInline = (text: string) =>
  text
    .replaceAll(MD_LINK, "$1")
    .replaceAll(/\*\*([^*]+)\*\*/gu, "$1")
    .replaceAll(/__([^_]+)__/gu, "$1");

const escapeHtml = (raw: string) =>
  raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const mermaidHtml = (source: string, bg: string, fg: string) => `<!doctype html>
<html>
<head>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body { margin: 0; padding: 12px; background: ${bg}; color: ${fg}; font-family: -apple-system, system-ui, sans-serif; }
  .mermaid { display: flex; justify-content: center; overflow-x: auto; }
  pre { margin: 0; font-size: 12px; white-space: pre-wrap; opacity: 0.85; }
</style>
<script type="module">
  import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
  mermaid.initialize({ startOnLoad: true, theme: '${bg === "#161615" ? "dark" : "default"}' });
</script>
</head>
<body><div class="mermaid">${escapeHtml(source)}</div></body>
</html>`;

const CodeBlockView = ({
  lang,
  code,
  blockedOrigin,
  theme,
}: {
  lang: string;
  code: string;
  blockedOrigin: string;
  theme: Theme;
}) => {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const isDiff = lang === "diff" || lang === "patch";
  const isMermaid = lang === "mermaid";
  const codeLines = code.split("\n");
  const clipped = !expanded && codeLines.length > INITIAL_CODE_LINES;
  const shownLines = clipped ? codeLines.slice(0, INITIAL_CODE_LINES) : codeLines;

  return (
    <View
      layout={{ gap: 6, padding: 10 }}
      style={{
        background: theme.sunken,
        cornerRadius: 8,
        boxShadow: hairlineRing(theme.line),
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <Text fontSize={11.5} fontWeight="medium" color={isMermaid ? theme.signal : theme.quiet}>
          {isMermaid ? "mermaid diagram" : lang || "code"}
        </Text>
        <View layout={{ flexDirection: "row", gap: 10 }}>
          {isMermaid && (
            <Pressable onPress={() => setShowSource((v) => !v)}>
              <Text fontSize={11.5} color={theme.link}>
                {showSource ? "Diagram" : "Source"}
              </Text>
            </Pressable>
          )}
          <Pressable
            onPress={() => {
              writeClipboard(code);
              setCopied(true);
            }}
          >
            <Text fontSize={11.5} color={copied ? theme.success : theme.muted}>
              {copied ? "Copied" : "Copy"}
            </Text>
          </Pressable>
        </View>
      </View>

      {isMermaid && !showSource ? (
        <View layout={{ height: 220 }}>
          <NativeWebView
            html={mermaidHtml(code, theme.bg, theme.text)}
            blockedOrigin={blockedOrigin}
            layout={{ flex: 1 }}
          />
        </View>
      ) : isDiff ? (
        <View layout={{ gap: 1 }}>
          {shownLines.map((line, idx) => (
            <View
              key={idx}
              layout={{ paddingHorizontal: 4, paddingVertical: 1 }}
              style={{
                background: line.startsWith("+")
                  ? theme.addBg
                  : line.startsWith("-")
                    ? theme.delBg
                    : undefined,
                cornerRadius: 3,
              }}
            >
              <Text
                fontSize={12}
                lineHeight={17}
                color={
                  line.startsWith("+")
                    ? theme.success
                    : line.startsWith("-")
                      ? theme.danger
                      : line.startsWith("@@")
                        ? theme.signal
                        : theme.text
                }
              >
                {line || " "}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <Text fontSize={12} lineHeight={17.5} color={theme.text}>
          {shownLines.join("\n")}
        </Text>
      )}

      {clipped && (
        <Pressable
          onPress={() => setExpanded(true)}
          layout={{ alignSelf: "flex-start", paddingVertical: 4 }}
        >
          <Text fontSize={12} color={theme.link}>
            {`Show all ${codeLines.length} lines`}
          </Text>
        </Pressable>
      )}
    </View>
  );
};

export const FileAttachments = ({
  endpoint,
  files,
  theme,
}: {
  endpoint: Endpoint;
  files: Line["files"];
  theme: Theme;
}) => {
  const [previewId, setPreviewId] = useState<string>();

  if (files.length === 0) {
    return null;
  }

  return (
    <View layout={{ gap: 8 }}>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {files.map((file) => {
          const active = previewId === file.file;

          return (
            <Pressable
              key={file.file}
              onPress={() => setPreviewId(active ? undefined : file.file)}
              layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
              style={{
                background: active ? theme.accentBg : theme.surfaceAlt,
                cornerRadius: 8,
                boxShadow: hairlineRing(active ? theme.accent : theme.lineStrong),
              }}
            >
              <Text fontSize={12.5} color={active ? theme.accent : theme.link}>
                {`${file.kind === "video" ? "▶" : "🖼"} ${file.name}`}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {previewId !== undefined && (
        <View
          layout={{ gap: 6, padding: 8 }}
          style={{
            background: theme.surface,
            cornerRadius: 10,
            boxShadow: hairlineRing(theme.lineStrong),
          }}
        >
          <View
            layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
          >
            <Pressable
              onPress={() => {
                void openExternalUrl(fileFullUrl(endpoint, previewId));
              }}
            >
              <Text fontSize={12} color={theme.link}>
                Open in Safari →
              </Text>
            </Pressable>
            <Pressable onPress={() => setPreviewId(undefined)}>
              <Text fontSize={12} color={theme.muted}>
                Close
              </Text>
            </Pressable>
          </View>
          <View layout={{ height: 220 }}>
            <NativeWebView
              url={fileFullUrl(endpoint, previewId)}
              blockedOrigin=""
              layout={{ flex: 1 }}
            />
          </View>
        </View>
      )}
    </View>
  );
};

export const VisualCard = ({
  origin,
  sessionId,
  rev,
  theme,
}: {
  origin: Origin;
  sessionId: string;
  rev: number;
  theme: Theme;
}) => {
  const [source, setSource] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const text = await visualSource(origin, sessionId, rev);

        if (active) {
          setSource(text);
        }
      } catch (error) {
        if (active) {
          setError(errorMessage(Predicate.isError(error) ? error : String(error)));
        }
      }
    };

    void load();

    return () => {
      active = false;
    };
  }, [origin, sessionId, rev]);

  if (error !== undefined) {
    return (
      <Text fontSize={12} color={theme.danger}>
        {`Visual unavailable: ${error}`}
      </Text>
    );
  }

  if (source === undefined) {
    return (
      <Text fontSize={12} color={theme.quiet}>
        Loading visual…
      </Text>
    );
  }

  const trimmed = source.trim();
  const html = trimmed.startsWith("<") ? trimmed : mermaidHtml(trimmed, theme.bg, theme.text);

  return (
    <View
      layout={{ height: 220 }}
      style={{ cornerRadius: 8, boxShadow: hairlineRing(theme.lineStrong) }}
    >
      <NativeWebView html={html} blockedOrigin={origin.base} layout={{ flex: 1 }} />
    </View>
  );
};

export const RichMessage = ({
  text,
  theme,
  blockedOrigin = "",
  showCopy = false,
}: {
  text: string;
  theme: Theme;
  blockedOrigin?: string;
  showCopy?: boolean;
}) => {
  const [copied, setCopied] = useState(false);
  const blocks = useMemo(() => parseBlocks(text), [text]);
  const links = useMemo(() => extractLinks(text), [text]);

  return (
    <View layout={{ gap: 8 }}>
      {blocks.map((block, index) => {
        if (block.kind === "heading") {
          const size = [18, 16.5][block.level - 1] ?? 15.5;

          return (
            <Text
              key={index}
              fontSize={size}
              lineHeight={size + 6}
              fontWeight="bold"
              color={theme.text}
            >
              {formatInline(block.text)}
            </Text>
          );
        }

        if (block.kind === "code") {
          return (
            <CodeBlockView
              key={index}
              lang={block.lang}
              code={block.code}
              blockedOrigin={blockedOrigin}
              theme={theme}
            />
          );
        }

        if (block.kind === "table") {
          return (
            <View
              key={index}
              layout={{ padding: 8, gap: 6 }}
              style={{
                background: theme.sunken,
                cornerRadius: 8,
                boxShadow: hairlineRing(theme.line),
              }}
            >
              <View layout={{ flexDirection: "row", gap: 8 }}>
                {block.headers.map((header, colIdx) => (
                  <Text
                    key={colIdx}
                    fontSize={12}
                    fontWeight="semibold"
                    color={theme.text}
                    layout={{ flex: 1 }}
                  >
                    {formatInline(header)}
                  </Text>
                ))}
              </View>
              <View layout={{ height: 1 }} style={{ background: theme.line }} />
              {block.rows.map((row, rowIdx) => (
                <View key={rowIdx} layout={{ flexDirection: "row", gap: 8 }}>
                  {row.map((cell, colIdx) => (
                    <Text
                      key={colIdx}
                      fontSize={12}
                      lineHeight={17}
                      color={theme.muted}
                      layout={{ flex: 1 }}
                    >
                      {formatInline(cell)}
                    </Text>
                  ))}
                </View>
              ))}
            </View>
          );
        }

        if (block.kind === "quote") {
          return (
            <View
              key={index}
              layout={{ paddingLeft: 10, paddingVertical: 4 }}
              style={{
                background: theme.surfaceAlt,
                cornerRadius: 6,
                boxShadow: hairlineRing(theme.line),
              }}
            >
              <Text fontSize={14} lineHeight={20} color={theme.muted}>
                {formatInline(block.text)}
              </Text>
            </View>
          );
        }

        if (block.kind === "list") {
          return (
            <View key={index} layout={{ gap: 4, paddingLeft: 4 }}>
              {block.items.map((item, itemIdx) => (
                <Text key={itemIdx} fontSize={15} lineHeight={22} color={theme.text}>
                  {`• ${formatInline(item)}`}
                </Text>
              ))}
            </View>
          );
        }

        if (block.kind === "rule") {
          return <View key={index} layout={{ height: 1 }} style={{ background: theme.line }} />;
        }

        return (
          <Text key={index} fontSize={15.5} lineHeight={23} color={theme.text}>
            {formatInline(block.text)}
          </Text>
        );
      })}

      {links.length > 0 && (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {links.map((link) => (
            <Pressable
              key={link.url}
              onPress={() => {
                void openExternalUrl(link.url);
              }}
              layout={{ paddingHorizontal: 8, paddingVertical: 4 }}
              style={{
                background: theme.surfaceAlt,
                cornerRadius: 6,
                boxShadow: hairlineRing(theme.line),
              }}
            >
              <Text fontSize={12} color={theme.link} numberOfLines={1}>
                {link.label.slice(0, 48)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      {showCopy && text.trim() !== "" && (
        <View layout={{ flexDirection: "row", justifyContent: "flex-start" }}>
          <Pressable
            onPress={() => {
              writeClipboard(text.trim());
              setCopied(true);
            }}
            layout={{ paddingHorizontal: 8, paddingVertical: 4 }}
            style={{ background: theme.surfaceAlt, cornerRadius: 6 }}
          >
            <Text fontSize={11.5} color={copied ? theme.success : theme.quiet}>
              {copied ? "Copied" : "Copy"}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
};
