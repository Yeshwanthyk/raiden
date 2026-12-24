import { Effect, Schema } from "effect";
import { openEdge } from "../core/edge.ts";
import type { KeysCell } from "./access.ts";
import { Keys, signedIn } from "./access.ts";
import { AccessVars, NotSetUp } from "./contract.ts";

const varsOf = Schema.decodeUnknownEffect(AccessVars);

const refusal = (status: number, message: string) => new Response(message, { status });

export class Access {
  readonly #layer = Keys.layer({} satisfies KeysCell);

  async refuse(request: Request, env: Env) {
    const edge = openEdge(this.#layer);

    try {
      return await edge.runPromise(
        varsOf(env).pipe(
          Effect.mapError(() => new NotSetUp()),
          Effect.flatMap((vars) => signedIn(request, vars)),
          Effect.match({
            onSuccess: () => undefined,
            onFailure: (refused) => refusal(refused.refusal.status, refused.refusal.message),
          }),
        ),
      );
    } finally {
      await edge.dispose();
    }
  }

  async principal(request: Request, env: Env) {
    const edge = openEdge(this.#layer);

    try {
      return await edge.runPromise(
        varsOf(env).pipe(
          Effect.mapError(() => new NotSetUp()),
          Effect.flatMap((vars) => signedIn(request, vars)),
          Effect.match({
            onSuccess: ({ email }) => email,
            onFailure: () => undefined,
          }),
        ),
      );
    } finally {
      await edge.dispose();
    }
  }
}
