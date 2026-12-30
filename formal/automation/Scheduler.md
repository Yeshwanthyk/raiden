# Scheduler alarm check

`scheduler.sh` runs EveryState standalone over `Scheduler.tla` and `Scheduler.cfg` using `formal/feed/tla_chart.py`. Evidence (logs and negative configs) is in `work/formal-scheduler/`. The positive model passes **AlarmExact, TargetExclusive, LeaseFresh, SnoozeHeld, NoReminderCharge, deadlock and Progress**.

## Model

Home owns durable action rows (three actions on two targets), the daily model budget, two source renewal leases and the actual armed alarm time. Work is a draft action on target 1, a reminder on target 1, and a draft action on target 2. The first two fall due at the same tick. The reminder can be snoozed. Time advances only while an alarm is armed and stops at the armed time; reaching an alarm runs maintenance, desk wake, due claims/deferrals and completion/expiry recovery.

| Rule               | Meaning                                                                                                                                   | Negative control                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `AlarmExact`       | Online armed time equals the earliest durable deadline (actions, active run deadline, snooze wake, source refresh); offline has no alarm. | `Recover` off loses the wake on restart; `Rearm` off drops it after a busy/budget deferral; `SnoozeArm` off drops it on snooze. |
| `TargetExclusive`  | At most one active continuation per target.                                                                                               | `BusyLock` off starts a second run on a busy target.                                                                            |
| `LeaseFresh`       | Source maintenance renews before the source lease expires.                                                                                | `Independent` off blocks renewal while the bound target is busy or the budget is empty.                                         |
| `SnoozeHeld`       | A snoozed action does not execute before its wake time.                                                                                   | `SnoozeHold` off claims the snoozed action at its original due time.                                                            |
| `NoReminderCharge` | Inference budget is charged only for draft work, never for a reminder.                                                                    | `ReminderFree` off charges the reminder.                                                                                        |
| `Progress`         | Every action eventually completes and every due source renewal eventually runs.                                                           | `Recover` off, `SnoozeArm` off and `Refill` off fail progress.                                                                  |

## Bounds and assumptions

- Bounded clock `0..8`, three actions, two sources, budget cap 1, one crash/restart, one snooze per reminder, run window 3, retry gap 1, source refresh every 2 and lease span 4.
- Weak fairness on time, maintenance, desk wake, action claims, completion, expiry, budget refill and restart. Snoozing, crashing and arrivals are optional.
- The model is a contract model: a blocked action retries until it runs, so the ten-minute limit on waiting calendar runs is not modeled. It does not model storage atomicity, RPC delivery, execution success, or real wall-clock durations.
