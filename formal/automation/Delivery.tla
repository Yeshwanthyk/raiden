---- MODULE Delivery ----
EXTENDS Naturals
CONSTANTS Scope, ScopedKey, Rearm, Recover, BusyGuard, Freeze, Dedup, Fence, Publish

\* Three authorized (scope, event ID) pairs and one unbound scope.
Keys == 1..4
ScopeOf(k) == IF k <= 2 THEN 1 ELSE k - 1
EventId(k) == IF k = 2 THEN 2 ELSE 1
Bound(k) == ScopeOf(k) <= 2
SameReceipt(a, b) == /\ EventId(a) = EventId(b)
                     /\ (~ScopedKey \/ ScopeOf(a) = ScopeOf(b))

\* Home owns the receipt ledger and one frozen, generation-bound operation.
\* Session owns starts. seen bounds B's first arrival and observes intake; bad records violations.
VARIABLES ledger, stamp, gen, op, phase, starts, target, armed, online, crashed, lost, seen, bad
vars == <<ledger, stamp, gen, op, phase, starts, target, armed, online, crashed, lost, seen, bad>>
Gen(k) == IF ScopeOf(k) = 1 THEN gen ELSE 1
Current(k) == stamp[k] = Gen(k)
Pending == {k \in Keys : ledger[k] = "pending"}

Init == /\ ledger = [k \in Keys |-> "absent"] /\ stamp = [k \in Keys |-> 0]
        /\ gen = 1 /\ op = 0 /\ phase = "idle" /\ starts = [k \in Keys |-> 0]
        /\ target = "free" /\ online = TRUE /\ armed = FALSE /\ crashed = FALSE /\ lost = FALSE
        /\ seen = {} /\ bad = {}

Receive(k) ==
    /\ online /\ (Bound(k) \/ ~Scope)
    /\ (k # 2 \/ op = 1 \/ k \in seen) \* B first arrives during A's operation; replay may be later.
    /\ seen' = seen \cup {k}
    /\ IF \E j \in Keys : ledger[j] # "absent" /\ SameReceipt(k, j)
          THEN UNCHANGED <<ledger, stamp, armed>>
          ELSE /\ ledger' = [ledger EXCEPT ![k] = "pending"]
               /\ stamp' = [stamp EXCEPT ![k] = Gen(k)]
               /\ armed' = TRUE
    /\ UNCHANGED <<gen, op, phase, starts, target, online, crashed, lost, bad>>

Occupy == /\ target = "free" /\ target' = "busy"
          /\ UNCHANGED <<ledger, stamp, gen, op, phase, starts, armed, online, crashed, lost, seen, bad>>
Free == /\ target = "busy" /\ target' = "spent"
        /\ UNCHANGED <<ledger, stamp, gen, op, phase, starts, armed, online, crashed, lost, seen, bad>>
Defer == /\ online /\ armed /\ target = "busy"
         /\ IF op = 0 THEN \E k \in Pending : Current(k)
                     ELSE phase = "send" /\ starts[op] = 0 /\ Current(op)
         /\ armed' = Rearm
         /\ UNCHANGED <<ledger, stamp, gen, op, phase, starts, target, online, crashed, lost, seen, bad>>
Claim(k) == /\ online /\ armed /\ op = 0 /\ k \in Pending /\ Current(k) /\ target # "busy"
            /\ op' = k /\ phase' = "send"
            /\ UNCHANGED <<ledger, stamp, gen, starts, target, armed, online, crashed, lost, seen, bad>>

\* The target can become busy, or the rule can be replaced, after Home claims.
Start ==
    /\ online /\ armed /\ op # 0 /\ phase = "send"
    /\ ((starts[op] > 0 /\ Dedup) \/ ((Current(op) \/ ~Fence) /\ (target # "busy" \/ ~BusyGuard)))
    /\ LET fresh == ~Dedup \/ starts[op] = 0 IN
       /\ starts' = IF fresh THEN [starts EXCEPT ![op] = @ + 1] ELSE starts
       /\ bad' = bad \cup {s \in {"stale-start", "busy-start"} :
                          fresh /\ IF s = "stale-start" THEN ~Current(op) ELSE target = "busy"}
    /\ phase' = "reply"
    /\ UNCHANGED <<ledger, stamp, gen, op, target, armed, online, crashed, lost, seen>>
LoseReply == /\ online /\ phase = "reply" /\ ~lost /\ lost' = TRUE /\ phase' = "send"
             /\ UNCHANGED <<ledger, stamp, gen, op, starts, target, armed, online, crashed, seen, bad>>
Confirm ==
    /\ online /\ armed /\ phase = "reply" /\ (Current(op) \/ ~Publish)
    /\ ledger' = [k \in Keys |-> IF k = op \/ (~Freeze /\ k \in Pending /\ ScopeOf(k) = ScopeOf(op)
                                                     /\ stamp[k] = stamp[op]) THEN "done" ELSE ledger[k]]
    /\ bad' = IF Current(op) THEN bad ELSE bad \cup {"stale-confirm"}
    /\ op' = 0 /\ phase' = "idle" /\ armed' = (\E k \in Keys : ledger'[k] = "pending")
    /\ UNCHANGED <<stamp, gen, starts, target, online, crashed, lost, seen>>

Replace == /\ online /\ gen = 1 /\ gen' = 2 /\ armed' = (Pending # {})
           /\ UNCHANGED <<ledger, stamp, op, phase, starts, target, online, crashed, lost, seen, bad>>
Cancel(k) ==
    /\ online /\ armed /\ k \in Pending /\ ~Current(k) /\ (op = k \/ op = 0)
    /\ ledger' = [ledger EXCEPT ![k] = "cancelled"]
    /\ op' = 0 /\ phase' = "idle" /\ armed' = (Pending \ {k} # {})
    /\ UNCHANGED <<stamp, gen, starts, target, online, crashed, lost, seen, bad>>

\* The wake handle can be lost independently of the durable queue and receipts.
Crash == /\ online /\ ~crashed /\ crashed' = TRUE /\ online' = FALSE /\ armed' = FALSE
         /\ UNCHANGED <<ledger, stamp, gen, op, phase, starts, target, lost, seen, bad>>
Restart == /\ ~online /\ online' = TRUE /\ armed' = (Recover /\ Pending # {})
           /\ UNCHANGED <<ledger, stamp, gen, op, phase, starts, target, crashed, lost, seen, bad>>
Idle == online /\ Pending = {} /\ UNCHANGED vars

ClaimNext == \E k \in Keys : Claim(k)
CancelNext == \E k \in Keys : Cancel(k)
Next == (\E k \in Keys : Receive(k)) \/ Occupy \/ Free \/ Defer \/ ClaimNext \/ Start
        \/ LoseReply \/ Confirm \/ Replace \/ CancelNext \/ Crash \/ Restart \/ Idle
Spec == Init /\ [][Next]_vars /\ WF_vars(Free) /\ WF_vars(ClaimNext) /\ WF_vars(Start)
        /\ WF_vars(Confirm) /\ WF_vars(CancelNext) /\ WF_vars(Restart)

ScopedReceipts == \A k \in Keys : (ledger[k] # "absent") = (Bound(k) /\ k \in seen)
WakeArmed == online /\ Pending # {} => armed
NoBusyStart == "busy-start" \notin bad
NoLateStart == "stale-start" \notin bad
NoLateConfirm == "stale-confirm" \notin bad
Once == \A k \in Keys : starts[k] <= 1
NoLostOccurrence == \A k \in Keys : ledger[k] = "done" => starts[k] > 0
Progress == \A k \in Keys : (k \in Pending) ~> (ledger[k] \in {"done", "cancelled"})
====
