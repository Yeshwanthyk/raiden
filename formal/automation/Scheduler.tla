---- MODULE Scheduler ----
\* Home's shared alarm contract: target contention, independent source renewal,
\* desk snoozes, daily model budget, the actual armed alarm, and crash recovery.
EXTENDS Naturals

CONSTANTS Recover, Rearm, Independent, SnoozeArm, SnoozeHold, BusyLock, ReminderFree, Refill

Work == 1..3
Sources == 1..2
TargetOf(a) == IF a = 3 THEN 2 ELSE 1
KindOf(a) == IF a = 2 THEN "reminder" ELSE "draft"
SourceTarget(s) == s

MaxTime == 8
Cap == 1
CrashLimit == 1
RefreshEvery == 2
LeaseSpan == 4
RunWindow == 3
RetryGap == 1
SnoozeDelay == 3

InitState == [a \in Work |-> "pending"]
InitDue == [a \in Work |-> IF a = 1 THEN 2 ELSE IF a = 2 THEN 3 ELSE 4]
InitDeadline == [a \in Work |-> 0]
InitUntil == [a \in Work |-> 0]
InitRefresh == [s \in Sources |-> s]
InitLease == [s \in Sources |-> s + 3]

\* Home owns the durable rows and the one alarm time; Session owns run execution.
VARIABLES now, online, crashes, alarm, state, due, deadline, until, budget,
          reminderCharges, refresh, lease
vars == <<now, online, crashes, alarm, state, due, deadline, until, budget,
          reminderCharges, refresh, lease>>

Deadlines(st, du, dl, un, rf) ==
     {du[a] : a \in {b \in Work : st[b] = "pending"}}
  \cup {dl[a] : a \in {b \in Work : st[b] = "active"}}
  \cup {un[a] : a \in {b \in Work : st[b] = "snoozed"}}
  \cup {rf[s] : s \in Sources}

EarliestOf(st, du, dl, un, rf) ==
    LET ds == Deadlines(st, du, dl, un, rf)
    IN IF ds = {} THEN 0 ELSE CHOOSE x \in ds : \A y \in ds : x <= y

Busy(t) == \E a \in Work : state[a] = "active" /\ TargetOf(a) = t
BusyBlocked(a) ==
    BusyLock /\ \E b \in Work : state[b] = "active" /\ TargetOf(b) = TargetOf(a)
BudgetBlocked(a) ==
    (KindOf(a) = "draft" /\ budget = 0)
    \/ (KindOf(a) = "reminder" /\ ~ReminderFree /\ budget = 0)

Eligible(a) ==
    (state[a] = "pending" /\ due[a] <= now)
    \/ (~SnoozeHold /\ state[a] = "snoozed" /\ due[a] <= now)

Init ==
    /\ now = 0 /\ online = TRUE /\ crashes = 0
    /\ alarm = EarliestOf(InitState, InitDue, InitDeadline, InitUntil, InitRefresh)
    /\ state = InitState /\ due = InitDue /\ deadline = InitDeadline /\ until = InitUntil
    /\ budget = Cap /\ reminderCharges = 0
    /\ refresh = InitRefresh /\ lease = InitLease

\* Time only advances while an alarm is armed; reaching the alarm runs Home's tick actions.
Tick ==
    /\ online /\ now < MaxTime /\ alarm # 0 /\ now < alarm
    /\ now' = now + 1
    /\ UNCHANGED <<online, crashes, alarm, state, due, deadline, until, budget,
                   reminderCharges, refresh, lease>>

\* Source maintenance does not consult target contention, budget, or desk snoozes.
Maintain ==
    /\ online /\ alarm # 0 /\ now >= alarm
    /\ \E s \in Sources :
        refresh[s] <= now
        /\ LET ok == Independent \/ (~Busy(SourceTarget(s)) /\ budget > 0)
               rf == [u \in Sources |-> IF u = s THEN now + (IF ok THEN RefreshEvery ELSE 1)
                                        ELSE refresh[u]]
               ls == [u \in Sources |-> IF u = s /\ ok THEN now + LeaseSpan ELSE lease[u]]
           IN refresh' = rf /\ lease' = ls
              /\ alarm' = EarliestOf(state, due, deadline, until, rf)
              /\ UNCHANGED <<now, online, crashes, state, due, deadline, until,
                             budget, reminderCharges>>

DeskWake ==
    /\ online /\ alarm # 0 /\ now >= alarm
    /\ \E a \in Work : state[a] = "snoozed" /\ until[a] <= now
    /\ LET ns == [b \in Work |->
                    IF state[b] = "snoozed" /\ until[b] <= now THEN "pending" ELSE state[b]]
           nd == [b \in Work |->
                    IF state[b] = "snoozed" /\ until[b] <= now THEN now ELSE due[b]]
           nu == [b \in Work |->
                    IF state[b] = "snoozed" /\ until[b] <= now THEN 0 ELSE until[b]]
       IN state' = ns /\ due' = nd /\ until' = nu
          /\ alarm' = EarliestOf(ns, nd, deadline, nu, refresh)
          /\ UNCHANGED <<now, online, crashes, deadline, budget,
                         reminderCharges, refresh, lease>>

Attempt ==
    /\ online /\ alarm # 0 /\ now >= alarm
    /\ \E a \in Work :
        Eligible(a)
        /\ LET blocked == BusyBlocked(a) \/ BudgetBlocked(a)
               spend == ~blocked /\ budget > 0
                        /\ (KindOf(a) = "draft" \/ ~ReminderFree)
               charge == ~blocked /\ KindOf(a) = "reminder" /\ ~ReminderFree
               ns == [b \in Work |-> IF b = a /\ ~blocked THEN "active" ELSE state[b]]
               nd == [b \in Work |->
                        IF b = a
                        THEN (IF ~blocked THEN 0
                              ELSE IF now + RetryGap <= MaxTime THEN now + RetryGap ELSE MaxTime)
                        ELSE due[b]]
               nl == [b \in Work |-> IF b = a /\ ~blocked THEN now + RunWindow ELSE deadline[b]]
               nb == IF spend THEN budget - 1 ELSE budget
               nc == IF charge THEN reminderCharges + 1 ELSE reminderCharges
               na == IF blocked /\ ~Rearm THEN 0
                     ELSE EarliestOf(ns, nd, nl, until, refresh)
           IN state' = ns /\ due' = nd /\ deadline' = nl
              /\ budget' = nb /\ reminderCharges' = nc /\ alarm' = na
              /\ UNCHANGED <<now, online, crashes, until, refresh, lease>>

Complete ==
    /\ online
    /\ \E a \in Work :
        state[a] = "active"
        /\ LET ns == [state EXCEPT ![a] = "done"]
               nd == [due EXCEPT ![a] = 0]
               nl == [deadline EXCEPT ![a] = 0]
               nu == [until EXCEPT ![a] = 0]
           IN state' = ns /\ due' = nd /\ deadline' = nl /\ until' = nu
              /\ alarm' = EarliestOf(ns, nd, nl, nu, refresh)
              /\ UNCHANGED <<now, online, crashes, budget,
                             reminderCharges, refresh, lease>>

Expire ==
    /\ online
    /\ \E a \in Work :
        state[a] = "active" /\ now >= deadline[a]
        /\ LET ns == [state EXCEPT ![a] = "pending"]
               nd == [due EXCEPT ![a] = now]
               nl == [deadline EXCEPT ![a] = 0]
           IN state' = ns /\ due' = nd /\ deadline' = nl
              /\ alarm' = EarliestOf(ns, nd, nl, until, refresh)
              /\ UNCHANGED <<now, online, crashes, until, budget,
                             reminderCharges, refresh, lease>>

Snooze ==
    /\ online
    /\ \E a \in Work :
        a = 2 /\ state[a] = "pending" /\ until[a] = 0 /\ now < due[a]
        /\ now + SnoozeDelay <= MaxTime
        /\ LET ns == [state EXCEPT ![a] = "snoozed"]
               nu == [until EXCEPT ![a] = now + SnoozeDelay]
               na == IF SnoozeArm THEN EarliestOf(ns, due, deadline, nu, refresh) ELSE 0
           IN state' = ns /\ until' = nu /\ alarm' = na
              /\ UNCHANGED <<now, online, crashes, due, deadline, budget,
                             reminderCharges, refresh, lease>>

Replenish ==
    /\ Refill /\ online /\ budget < Cap
    /\ budget' = Cap
    /\ alarm' = EarliestOf(state, due, deadline, until, refresh)
    /\ UNCHANGED <<now, online, crashes, state, due, deadline, until,
                   reminderCharges, refresh, lease>>

Crash ==
    /\ online /\ crashes < CrashLimit
    /\ online' = FALSE /\ crashes' = crashes + 1 /\ alarm' = 0
    /\ UNCHANGED <<now, state, due, deadline, until, budget, reminderCharges,
                   refresh, lease>>

Restart ==
    /\ ~online
    /\ online' = TRUE
    /\ alarm' = IF Recover THEN EarliestOf(state, due, deadline, until, refresh) ELSE 0
    /\ UNCHANGED <<now, crashes, state, due, deadline, until, budget,
                   reminderCharges, refresh, lease>>

Idle ==
    /\ online /\ now = MaxTime /\ alarm # 0 /\ alarm > now
    /\ \A a \in Work : state[a] = "done"
    /\ (budget = Cap \/ ~Refill)
    /\ UNCHANGED vars

Next == Tick \/ Maintain \/ DeskWake \/ Attempt \/ Complete \/ Expire \/ Snooze
        \/ Replenish \/ Crash \/ Restart \/ Idle

Spec == Init /\ [][Next]_vars
        /\ WF_vars(Tick) /\ WF_vars(Maintain) /\ WF_vars(DeskWake)
        /\ WF_vars(Attempt) /\ WF_vars(Complete) /\ WF_vars(Expire)
        /\ WF_vars(Replenish) /\ WF_vars(Restart)

\* The armed alarm is the earliest durable deadline, or none while offline.
AlarmExact == alarm = IF online THEN EarliestOf(state, due, deadline, until, refresh) ELSE 0
TargetExclusive == \A a, b \in Work :
    state[a] = "active" /\ state[b] = "active" /\ TargetOf(a) = TargetOf(b) => a = b
LeaseFresh == \A s \in Sources : now < lease[s]
SnoozeHeld == \A a \in Work : state[a] \in {"active", "done"} => until[a] <= now
NoReminderCharge == reminderCharges = 0

Progress ==
    /\ \A a \in Work : (state[a] # "done") ~> (state[a] = "done")
    /\ \A s \in Sources : (online /\ now >= refresh[s]) ~> (now < refresh[s])
====
