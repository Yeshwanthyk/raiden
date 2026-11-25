import { CLAUDE_PORT } from "../../src/providers/claude/wire.ts";
import { openBridge } from "./bridge.ts";

openBridge({ executable: "/package/claude" }).server.listen(CLAUDE_PORT, "0.0.0.0");
