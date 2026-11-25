import { Option } from "effect";
import { Session as RaidenSession } from "../../src/session/object.ts";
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
  default,
} from "../../src/worker.ts";

export class Session extends RaidenSession {
  protected override openSandbox() {
    return Option.some(testSandbox(this.ctx));
  }
}
