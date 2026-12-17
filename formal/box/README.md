# Box preview lifecycle

Run `bash formal/box/run.sh` with the invariants skill installed, or point
`TLA_CHART` at its runner. Spock induction uses Z3. Run
`pnpm exec vitest run src/box src/ui/box.test.tsx src/session/exec.test.ts`
for the corresponding implementation checks.

## What the user opens

A sidebar app is a directory in the persistent workspace. Publish the entry
page at `/workspace/app/index.html` and keep its assets under the same root.
Have the agent call `box_app` on `/` and the asset paths, compare hashes to
the build, then check interactions in a browser. The file check can verify
bytes even with the container asleep. It cannot establish that JavaScript
runs or that a lab works.

A port preview is a process. With just a saved server command, opening the
Box offers **Open server**. Submitting the form mints a fresh link. Only a
top-level navigation to an authorized port can restart it. App and port
origins have independent cookies and browser storage.

## Model boundary

The models follow one port, two overlapping navigations, and one late
completion from a stopped launch. A second tab joining has no visible phase
change. Stop releases ownership immediately. A late completion may still
run cleanup. `stale` represents the existence of one such callback. The
static path models a visit while the container sleeps. Closing the page
leaves the container asleep. Static visits during a running server are
independent and omitted.

| Event        | Implementation boundary                                                            | Check                                          |
| ------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------- |
| Static       | Box app link and appResponse read workspace files                                  | App and agent agree after eviction, no alarm   |
| Open, Second | Box.#reopen and shared reserve the port before Home lookup                         | Shared limits pending launches to one per port |
| Finish       | Box.#serve checks the probe, current owner and process before publishing           | Probed forbids serving before an answer        |
| Stop, Late   | stopServer deletes the reservation and shared compares promise identity on release | Owned keeps the replacement in charge          |
| Sleep        | Box.#working and comeBack defer idle sleep during startup                          | Protected forbids interrupting a start         |
| Remove       | Box.#halt cancels reservations and deletion guards reject later reads              | Deleted is terminal for visible operations     |

EveryState checks deadlock and Settles with weak fairness on Finish. A
pending start eventually answers or fails provided its storage, setup,
process and network operations return or time out. The model allows a
stop or deletion instead. System stalls outside those assumptions, exact
wall-clock deadlines, persistence during crashes, and unrelated ports
are outside the proof. Spock checks the same four safety rules and proves
them by induction over the model. Neither checker verifies TypeScript.

Early.cfg reproduces advertising readiness on process creation. The other
negative controls independently remove ownership, sharing, idle protection
or completion. The runner requires each fault to be detected. The controlled
Box test uses the actual signed preview handler, storage and alarm with a
controllable server. The idle test separately schedules an old completion
after replacement and before a third caller.
