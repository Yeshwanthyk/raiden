import { Option } from "effect";
import { within } from "../core/within.ts";
import type { Checkout } from "./checkout.ts";
import { DEADLINE, INSTALLED } from "./exec.ts";
import type { Box, RunEvent, Runner, Stop } from "./exec.ts";
import { ROOT } from "./root.ts";
import { bash, said, SCRIPTS } from "./sandbox.ts";
import type { Process } from "./sandbox.ts";

const DRAIN_MS = 2000;

type Command = { stopped: Promise<Stop | undefined> };

const eventsOf = (process: Process, command: Command, notice: Option.Option<string>) =>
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

      const stopped = await within(command.stopped, DRAIN_MS).catch(() => undefined);

      controller.enqueue({ name: "exit", code, stopped });
      controller.close();
    },
  });

export const checkoutBox = (
  checkout: Pick<
    Checkout,
    | "sandbox"
    | "wake"
    | "epoch"
    | "touch"
    | "commandExited"
    | "notice"
    | "save"
    | "destroy"
    | "unsaved"
  >,
) => {
  const { sandbox } = checkout;

  let began = Option.none<number>();

  const commands = new Map<string, Command>();

  const kill = async (exec: string, why?: Stop) => {
    if (!sandbox.running()) {
      return;
    }

    const killing = bash(sandbox, "kill", [ROOT, encodeURIComponent(exec)]);

    const command = commands.get(exec);

    if (command !== undefined && why !== undefined) {
      const reached = killing
        .then(async ({ stdout }) => !(await stdout.getReader().read()).done)
        .catch(() => false);

      const before = command.stopped;

      command.stopped = before.then(async (first) => first ?? ((await reached) ? why : undefined));
    }

    const process = await killing;

    await process.exitCode;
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

    const running: Command = { stopped: Promise.resolve(undefined) };

    commands.set(id, running);
    void process.exitCode.finally(() => commands.delete(id)).catch(() => undefined);
    void process.exitCode.then(() => checkout.commandExited(id)).catch(() => undefined);

    if (options.timeoutMs !== undefined) {
      const stop: Stop = { by: "deadline", ms: options.timeoutMs };

      const limit = setTimeout(() => void kill(id, stop).catch(() => undefined), stop.ms);

      void process.exitCode.finally(() => clearTimeout(limit)).catch(() => undefined);
    }

    return {
      id,
      log: `${ROOT}/.git/raiden/log/${encodeURIComponent(id)}`,
      events: () => eventsOf(process, running, checkout.notice()),
      kill: async () => kill(id, { by: "turn" }),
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
