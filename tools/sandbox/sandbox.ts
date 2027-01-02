import type { Process, Sandbox } from "../../src/session/sandbox.ts";
import { FRAMES, HEAD_BYTES, SANDBOX_HOST } from "./contract.ts";

const RUNNING = "test-sandbox";

const joined = (left: Uint8Array, right: Uint8Array) => {
  const out = new Uint8Array(left.length + right.length);

  out.set(left);
  out.set(right, left.length);

  return out;
};

const piped = () => {
  let into: ReadableStreamDefaultController<Uint8Array> | undefined;

  const readable = new ReadableStream<Uint8Array>({
    start: (controller) => {
      into = controller;
    },
    cancel: () => {
      into = undefined;
    },
  });

  return {
    readable,
    write: (bytes: Uint8Array) => into?.enqueue(bytes),
    close: () => into?.close(),
  };
};

const processOf = (body: ReadableStream<Uint8Array>, kill: () => void) => {
  const stdout = piped();

  const stderr = piped();

  const exit = Promise.withResolvers<number>();

  const place = (kind: number | undefined, bytes: Uint8Array) => {
    if (kind === FRAMES.exit) {
      exit.resolve(Number(new TextDecoder().decode(bytes)));
    } else {
      (kind === FRAMES.stdout ? stdout : stderr).write(bytes);
    }
  };

  const take = async () => {
    let held = new Uint8Array();

    for await (const chunk of body) {
      held = joined(held, chunk);

      while (held.length >= HEAD_BYTES) {
        const size = new DataView(held.buffer, held.byteOffset).getUint32(1);

        if (held.length < HEAD_BYTES + size) {
          break;
        }

        place(held[0], held.slice(HEAD_BYTES, HEAD_BYTES + size));
        held = held.slice(HEAD_BYTES + size);
      }
    }
  };

  void take()
    .catch(exit.reject)
    .finally(() => {
      stdout.close();
      stderr.close();
    });
  exit.promise.catch(() => undefined);

  const process: Process = {
    stdout: stdout.readable,
    stderr: stderr.readable,
    exitCode: exit.promise,
    kill,
  };

  return process;
};

const toTests = (ctx: DurableObjectState) => async (path: string, body: Uint8Array<ArrayBuffer>) =>
  fetch(`https://${SANDBOX_HOST}/${ctx.id.toString()}/${path}`, { method: "POST", body });

export const testSandbox = (ctx: DurableObjectState, send = toTests(ctx)) => {
  const post = async (path: string, body = new Uint8Array(0)) => send(path, body);

  const running = () => ctx.storage.kv.get(RUNNING) === true;

  const sandbox: Sandbox = {
    running,
    start: async () => {
      ctx.storage.kv.put(RUNNING, true);
    },
    exec: async (argv, options = {}) => {
      const { env = {}, stdin } = options;

      if (!running()) {
        throw new Error("The sandbox is not running.");
      }

      const key = crypto.randomUUID();

      const call = new TextEncoder().encode(`${JSON.stringify({ argv, env })}\n`);

      const input =
        stdin === undefined
          ? new Uint8Array()
          : new Uint8Array(await new Response(stdin).arrayBuffer());

      const answer = await post(`exec/${key}`, joined(call, input));

      if (answer.body === null) {
        throw new Error("The sandbox did not answer.");
      }

      const body = answer.body.pipeThrough(new IdentityTransformStream());

      return processOf(body, () => void post(`kill/${key}`).catch(() => undefined));
    },
    destroy: async () => {
      ctx.storage.kv.delete(RUNNING);
      await post("destroy");
    },
    fetchPort: async () => new Response("served"),
  };

  return sandbox;
};
