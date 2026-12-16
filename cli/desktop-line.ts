import { activityOf, OUTPUT_LINES } from "../src/protocol/activity.ts";
import { patchOf } from "../src/protocol/conversation.ts";
import type { Line, Tool } from "../src/protocol/conversation.ts";
import { fenceDiffs } from "../src/protocol/markdown.ts";

const LIMIT = 4096;

const desktopTool = (line: Line, tool: Tool) => {
  const { command, output, target, verb, shortened, failure } = activityOf(line, tool);
  const tail = failure !== undefined || tool.running;
  const body = patchOf(tool) ?? output;
  const input = command || shortened ? line.text.trim() : "";
  const detail = [input, body].filter(Boolean).join("\n");
  const excerpt = tail ? detail.slice(-LIMIT) : detail.slice(0, LIMIT);
  const lines = excerpt.split("\n");

  const shown =
    lines.length <= OUTPUT_LINES
      ? excerpt
      : (tail ? lines.slice(-OUTPUT_LINES) : lines.slice(0, OUTPUT_LINES)).join("\n");

  return {
    call: tool.call,
    command,
    target: target.toWellFormed(),
    verb,
    running: tool.running,
    failure: failure ?? "",
    detail: shown.toWellFormed(),
    clipped: shown.length < detail.length,
    tail:
      failure !== undefined || (tool.running && command)
        ? output
            .slice(output.lastIndexOf("\n") + 1)
            .slice(-256)
            .toWellFormed()
        : "",
  };
};

export const desktopLine = (line: Line) => {
  const tool = line.tool === undefined ? null : desktopTool(line, line.tool);
  const text = tool === null ? line.text : "";
  const rendered = line.role === "assistant" ? fenceDiffs(text) : text;

  return {
    id: line.id,
    role: line.role,
    text,
    rendered: rendered === text ? null : rendered,
    files: line.files.map((file) => file.name),
    tool,
  };
};
