import { describe, expect, it } from "vitest";
import { audiences } from "./access.ts";

const ACCESS_AUD = "0123456789abcdef";

const MCP_ACCESS_AUD = "fedcba9876543210";

describe("Access audiences", () => {
  it("accepts the MCP audience only on the MCP path", () => {
    expect(audiences({ ACCESS_AUD, MCP_ACCESS_AUD }, "/mcp")).toStrictEqual([
      ACCESS_AUD,
      MCP_ACCESS_AUD,
    ]);
    expect(audiences({ ACCESS_AUD, MCP_ACCESS_AUD }, "/api/sessions")).toStrictEqual([ACCESS_AUD]);
    expect(audiences({ ACCESS_AUD, MCP_ACCESS_AUD: "" }, "/mcp")).toStrictEqual([ACCESS_AUD]);
    expect(audiences({ ACCESS_AUD }, "/mcp")).toStrictEqual([ACCESS_AUD]);
  });
});
