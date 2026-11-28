import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import {
  HTML_CHARS,
  HTML_MAX_HEIGHT,
  HTML_MIN_HEIGHT,
  HTML_TITLE_CHARS,
  HtmlRenderArgs,
} from "../protocol/html.ts";

const argsOf = Schema.decodeUnknownOption(HtmlRenderArgs);

const text = (said: string) => [{ type: "text" as const, text: said }];

const NEEDED = `Give a title of 1 to ${HTML_TITLE_CHARS} characters, inline html of 1 to ${HTML_CHARS} characters, and an optional integer height between ${HTML_MIN_HEIGHT} and ${HTML_MAX_HEIGHT}.`;

export const createHtmlRenderTool = () => {
  const tool: ToolRegistration = {
    name: "html_render",
    description:
      "Show a finished self-contained HTML page (chart, diagram, interactive mockup) inline in this chat. Do not announce or restate the page. Frame width matches reply width on the chat background. Leave html, body, and the outer element with no background color, no outer card, border, banner title, or side padding; a box that needs its own background gets 16px padding and var(--radius) corners. Give charts fixed pixel heights and let content set the height; never use vh units or height:100% on html or body. Use theme CSS variables on :root instead of fixed colors: --background, --foreground, --muted, --card, --popover, --secondary, --border, --ring, --primary, --accent, --destructive, --warning, --success, --info, --code-background (most have -foreground; accent, destructive, and warning also have -surface), --chart-1 to --chart-6, --radius, --font-sans, --font-mono.",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          maxLength: HTML_TITLE_CHARS,
          description: "Short descriptive title for the rendered artifact.",
        },
        html: {
          type: "string",
          maxLength: HTML_CHARS,
          description: "Self-contained inline HTML with any <style> and <script> inline.",
        },
        height: {
          type: "integer",
          minimum: HTML_MIN_HEIGHT,
          maximum: HTML_MAX_HEIGHT,
          description: "Optional initial height hint in CSS pixels (80 to 2000).",
        },
      },
      required: ["title", "html"],
      additionalProperties: false,
    },
    replay: "safe",
    execute: async (args) => {
      const parsed = argsOf(args);

      if (Option.isNone(parsed)) {
        return { output: text(NEEDED), isError: true };
      }

      return {
        output: text(`Rendered "${parsed.value.title}" inline.`),
        isError: false,
      };
    },
  };

  return tool;
};
