import type { bootLinuxVm } from "./linux.ts";

type LinuxVm = Awaited<ReturnType<typeof bootLinuxVm>>;

type Stopped = Awaited<ReturnType<LinuxVm["stop"]>>;

type Stoppable = { readonly stop: () => Promise<Stopped> };

export const linuxVm = <Vm extends Stoppable = LinuxVm>(host: {
  readonly boot: () => Promise<Vm>;
  readonly booted: (vm: Vm) => void;
  readonly stopped: (outcome: Stopped) => void;
  readonly refused: () => string | undefined;
}) => {
  let running: Vm | undefined;
  let booting: Promise<Vm> | undefined;
  let stopping: Promise<void> | undefined;

  const boot = async () => {
    const vm = await host.boot();

    running = vm;
    host.booted(vm);

    return vm;
  };

  const halt = async () => {
    await booting?.catch(() => undefined);

    const vm = running;

    running = undefined;

    const outcome = await vm?.stop().catch(() => undefined);

    if (outcome !== undefined) {
      host.stopped(outcome);
    }
  };

  const stop = async () => {
    stopping ??= halt().finally(() => {
      stopping = undefined;
    });
    await stopping;
  };

  return {
    running: () => running !== undefined,
    ensure: async () => {
      while (stopping !== undefined) {
        await stopping;
      }

      const refusal = host.refused();

      if (refusal !== undefined) {
        throw new Error(refusal);
      }

      if (running !== undefined) {
        return running;
      }

      booting ??= boot().finally(() => {
        booting = undefined;
      });

      return booting;
    },
    stop,
    replace: async (vm: Vm) => {
      if (running === vm) {
        await stop();
      }
    },
    forget: (vm: Vm) => {
      if (running === vm) {
        running = undefined;
      }
    },
  };
};
