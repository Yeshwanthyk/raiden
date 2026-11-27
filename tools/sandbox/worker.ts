import { createInlineCodemodeSandbox } from "@earendil-works/pi-codemode/cloudflare";
import { Option } from "effect";
import { Access } from "../../src/access/wiring.ts";
import { Session as RaidenSession } from "../../src/session/object.ts";
import { worker } from "../../src/worker.ts";
import { testSandbox } from "./sandbox.ts";

export {
  Box,
  Claude,
  Egress,
  GithubProxy,
  Home,
  McpProxy,
  WorkspaceProxy,
  WorkspaceServiceProxy,
} from "../../src/worker.ts";

const INTERRUPT_BUDGET = 1000;

export default worker(new Access(), INTERRUPT_BUDGET);

export class Session extends RaidenSession {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, () => createInlineCodemodeSandbox({ interruptBudget: INTERRUPT_BUDGET }));
  }

  protected override openSandbox() {
    return Option.some(testSandbox(this.ctx));
  }
}
