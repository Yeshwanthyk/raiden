import { ManagedRuntime } from "effect";
import type { Effect, Layer } from "effect";

export interface Refusable {
  readonly _tag: string;
  readonly refusal: { readonly status: number; readonly message: string };
}

export const openEdge = <R>(layer: Layer.Layer<R>) => {
  const runtime = ManagedRuntime.make(layer);

  return {
    runPromise: <A>(effect: Effect.Effect<A, never, R>) => runtime.runPromise(effect),
    dispose: () => runtime.dispose(),
  };
};
