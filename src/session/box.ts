import { Option } from "effect";
import type { Checkout } from "./checkout.ts";
import { DEADLINE, INSTALLED } from "./exec.ts";
import type { Box, RunEvent, Runner } from "./exec.ts";
import { ROOT } from "./root.ts";
import { bash, said, SCRIPTS } from "./sandbox.ts";
import type { Process } from "./sandbox.ts";

const DRAIN_MS = 2000;

const eventsOf = (process: Process, notice: Option.Option<string>) =>
  new ReadableStream<RunEvent>({
    start: async (controller) => {
      if (Option.isSome(notice)) {
        controller.enqueue({ name: "stderr", value: `${notice.value}\n` });
      }

      const reading = (["stdout", "stderr"] as const).map((name) => ({
        name,
        reader: process[name].getReader(),
        decoder: new TextDecoder(),
      }));

      const read = Promise.all(
        reading.map(async ({ name, reader, decoder }) => {
          for (;;) {
            const next = await reader.read();

            if (next.done) {
              return;
            }

            controller.enqueue({ name, value: decoder.decode(next.value, { stream: true }) });
          }
        }),
      ).catch(() => undefined);

      const code = await process.exitCode;

      const over = Promise.withResolvers<void>();

      const drained = setTimeout(over.resolve, DRAIN_MS);

      await Promise.race([read, over.promise]);
      clearTimeout(drained);
      await Promise.all(reading.map(async ({ reader }) => reader.cancel().catch(() => undefined)));
      controller.enqueue({ name: "exit", code });
      controller.close();
    },
  });

export const checkoutBox = (checkout: Checkout) => {
  const { sandbox } = checkout;

  let began = Option.none<number>();

  const kill = async (exec: string) => {
    if (sandbox.running()) {
      const process = await bash(sandbox, "kill", [ROOT, encodeURIComponent(exec)]);

      await process.exitCode;
    }
  };

  const exec: Runner = async (command, options) => {
    await checkout.wake();
    began = Option.some(checkout.epoch());
    checkout.touch();

    const id = options.id ?? crypto.randomUUID();

    const env = {
      ...options.env,
      ...(options.base === undefined ? undefined : { PREVIEW_BASE: options.base }),
    };

    const process = await bash(
      sandbox,
      "run",
      [ROOT, options.cwd, encodeURIComponent(id), command],
      { env },
    );

    void process.exitCode.then(() => checkout.commandExited(id)).catch(() => undefined);

    if (options.timeoutMs !== undefined) {
      const limit = setTimeout(() => void kill(id).catch(() => undefined), options.timeoutMs);

      void process.exitCode.finally(() => clearTimeout(limit)).catch(() => undefined);
    }

    return {
      id,
      events: () => eventsOf(process, checkout.notice()),
      kill: async () => kill(id),
    };
  };

  return {
    exec,
    kill,
    installed: async (cwd) => {
      const process = await sandbox.exec([
        "sh",
        "-c",
        `cd "$1" && { ${INSTALLED}; }`,
        "raiden",
        cwd,
      ]);

      return (await process.exitCode) === 0;
    },
    push: async () => {
      await checkout.wake();

      return 0;
    },
    pull: async () => {
      const at = began;

      began = Option.none();

      if (Option.isSome(at) && at.value !== checkout.epoch()) {
        throw new Error("The sandbox restarted while the command ran.");
      }

      if (Option.isSome(at) || sandbox.running()) {
        checkout.touch();
      }

      await checkout.save();

      return 0;
    },
    destroy: checkout.destroy,
    fetchPort: sandbox.fetchPort,
    unsaved: checkout.unsaved,
    setup: {
      due: async () => {
        await checkout.wake();

        return Option.filter(
          Option.some(await said(sandbox, "setup", [ROOT, "check"])),
          (why) => why !== "",
        );
      },
      exec: async (id) => exec(SCRIPTS.setup, { id, cwd: ROOT, timeoutMs: DEADLINE }),
    },
  } satisfies Box;
};
