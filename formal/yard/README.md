# What is left when a box ends?

A run of `pnpm local:box` on Linux is one systemd unit and one folder. The launcher, its connection, the unit and the machine can each stop at any moment. `Yard` models one run from the moment it is asked for until nothing of it remains.

- `Owned`: a folder exists only while its unit does, or after a restart of the machine.
- `Private`: a login exists only while the run's processes do.
- `Spared`: starting another run never deletes one that is running.
- `Told`: "Nothing left" is printed only when the machine said so.
- `Ends`: once the link is lost, the run ends. A restarted machine waits for the next start.

Run `pnpm formal yard`. Checked with EveryState 0.4.12 and Spock 0.18.0. Output goes to `work/formal/yard`.

| Transition | Implementation                                 | Required effect                                                                      |
| ---------- | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| Up         | `up` in `yard.sh`                              | Start the unit. Create nothing outside it.                                           |
| Open       | `hold`, `inside`                               | The unit makes its folder, takes the code, then opens state on a tmpfs only it sees. |
| Notice     | `read` in `hold`, `startYard` in `remote.ts`   | End when the launcher's pipe closes.                                                 |
| Expire     | `LEASE` in `hold`                              | End after 60 seconds without a heartbeat.                                            |
| End        | `KillMode=control-group`, `KillSignal=SIGKILL` | Kill every process, which also drops the tmpfs.                                      |
| Remove     | `ExecStopPost`, `TimeoutStopSec=infinity`      | Remove the folder however long it takes.                                             |
| Sweep      | `sweep`, `live`                                | Remove a folder only when systemd says its unit is not running.                      |
| Report     | `left`, `proven` in `remote.ts`                | Ask the machine for folders, units and processes.                                    |
| Silence    | exit codes of `left`, read by `proven`         | Say "could not check" for any answer other than yes or no.                           |

Each rule has a broken control:

| Control  | What it removes                              | Breaks    |
| -------- | -------------------------------------------- | --------- |
| `before` | The unit makes its own folder                | `Owned`   |
| `slow`   | Removal has no time limit                    | `Owned`   |
| `disk`   | State stays in memory                        | `Private` |
| `blind`  | The sweep asks systemd first                 | `Spared`  |
| `silent` | No answer is reported as no answer           | `Told`    |
| `frozen` | The lease (TLA+ only, it is a progress rule) | `Ends`    |

`before`, `slow`, `blind` and `silent` were real defects in `yard.sh`, found while writing this table. `formal/yard/exercise.sh <ssh host>` replays them on a real machine. It needs systemd and takes about a minute.

The model covers one run. It assumes systemd runs `ExecStopPost`, that `rm` succeeds, and that the kernel frees a tmpfs with its last process. It does not cover `clean`, which removes every run on purpose, or the download caches that stay between runs.
