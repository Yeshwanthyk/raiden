import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { openCheckout } from "../../src/session/checkout.ts";
import type { Legacy } from "../../src/session/checkout.ts";
import { openFiles } from "../../src/session/files.ts";
import { clone } from "../../src/session/git.ts";
import { testSandbox } from "./sandbox.ts";

export const open = (
  state: DurableObjectState,
  legacy: () => Legacy | undefined = () => undefined,
) => {
  const saving: Array<Promise<void>> = [];

  let base: string | undefined;

  const checkout = openCheckout({
    sandbox: testSandbox(state),
    storage: state.storage,
    base: () => base,
    quiet: () => true,
    legacy,
    saved: (save) => saving.push(save),
  });

  const files = openFiles(checkout);

  return {
    checkout,
    files,
    rebase: (oid: string) => {
      base = oid;
    },
    run: async (...argv: ReadonlyArray<string>) => {
      await checkout.wake();

      const process = await checkout.sandbox.exec(["bash", "-c", ...argv]);

      const [out] = await Promise.all([new Response(process.stdout).text(), process.exitCode]);

      return out.trim();
    },
    write: async (path: string, text: string) => {
      await files.fs.writeFile(path, new TextEncoder().encode(text));
      await Promise.all(saving);
    },
    read: async (path: string) => new TextDecoder().decode(await files.read(path)),
  };
};

export type Opened = ReturnType<typeof open>;

export const inCheckout = async <A>(
  session: string,
  use: (opened: Opened, state: DurableObjectState) => Promise<A>,
) =>
  runInDurableObject(env.Session.getByName(session), async (_, state) => use(open(state), state));

export const seedCheckout = async (session: string, repo = `scripted/${session}`) =>
  inCheckout(session, async ({ checkout }) => {
    const cloned = await clone(checkout, repo, `raiden/${session}`);

    if (!cloned.ok) {
      throw new Error(cloned.reason);
    }

    return cloned.head;
  });
