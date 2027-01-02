import { Option, Schema } from "effect";
import { Access } from "../../src/access/wiring.ts";
import { Session as RaidenSession } from "../../src/session/object.ts";
import { GIT_HOST } from "../../src/session/root.ts";
import { worker } from "../../src/worker.ts";
import { BOX_ROUTE, BOX_SECRET } from "./contract.ts";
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

const varsOf = Schema.decodeUnknownSync(
  Schema.Struct({ LOCAL_BOX_URL: Schema.String, LOCAL_BOX_SECRET: Schema.String }),
);

const raiden = worker(new Access());

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    const { session, path } = BOX_ROUTE.exec(url.pathname)?.groups ?? {};

    if (session === undefined || path === undefined) {
      return raiden.fetch(request, env);
    }

    if (request.headers.get(BOX_SECRET) !== varsOf(env).LOCAL_BOX_SECRET) {
      return new Response("Forbidden.", { status: 403 });
    }

    return ctx.exports
      .GithubProxy({ props: { session } })
      .fetch(new Request(`http://${GIT_HOST}${path}${url.search}`, request));
  },
} satisfies ExportedHandler<Env>;

export class Session extends RaidenSession {
  protected override openSandbox() {
    const { LOCAL_BOX_URL, LOCAL_BOX_SECRET } = varsOf(this.env);

    const sandbox = testSandbox(this.ctx, async (path, body) =>
      fetch(`${LOCAL_BOX_URL}/${this.ctx.id.name ?? ""}/${path}`, {
        method: "POST",
        headers: { [BOX_SECRET]: LOCAL_BOX_SECRET },
        body,
      }),
    );

    return Option.some({
      ...sandbox,
      fetchPort: async () => {
        throw new Error("The local box has no previews.");
      },
    });
  }
}
