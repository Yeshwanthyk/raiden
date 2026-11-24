---- MODULE Recovery ----
\* A Session that was reset under a container command gets the user out: the
\* command is given up, durably, and the Session opens again.
\*
\* One Session DO waking again and again (object.ts onStart, #step). A tree
\* read (#inspect) over a tree too large for the isolate resets the object and
\* drops every event that is not durable yet.
\*
\* `wake` is the chart variable: where this wake stands.
\*
\* Library assumptions (stated; measured in docs/decisions.md, not proven here):
\*   A1 an append is durable only once storage.sync() resolves; a reset before
\*      that drops it.
\*   A2 the job driver starts the step again after every reset and never stops
\*      (agents 0.34.0: the strike is written to storage the reset condemned).
\*   A3 settle's container pull can reset the object too, every time.
\*
\* Each constant is one fix; a config that turns one off is the code without it.
\*   Bounded       a tree read stops at a fixed size (tree.ts BoundedTree).
\*   SyncFirst     a tree read waits for storage.sync() (object.ts #inspect).
\*   RecoverFirst  onStart leaves the tree unread while recovery is owed.
\*   Huge          the Workspace holds a tree too large to read whole.
EXTENDS Naturals
CONSTANTS Bounded, SyncFirst, RecoverFirst, Huge
VARIABLES wake, settles, said, ended, early
vars == <<wake, settles, said, ended, early>>

\* wake:    asleep, started (onStart), stepping (the reconcile step), gaveup
\*          (exec_ended appended), kept (exec_ended durable), open (idle).
\* settles: exec_settling events, synced before each settle (exec.ts expire).
\* said:    exec_ended is appended in memory.
\* ended:   exec_ended is durable.
\* early:   harm. A tree was read while the command's end was not durable.
LIMIT == 2

Init == /\ wake = "asleep"
        /\ settles = 0
        /\ said = FALSE
        /\ ended = FALSE
        /\ early = FALSE

Fatal == Huge /\ ~Bounded

Wake == /\ wake = "asleep"
        /\ wake' = "started"
        /\ UNCHANGED <<settles, said, ended, early>>

\* A reset keeps what is durable and nothing else.
Reset == /\ wake' = "asleep"
         /\ said' = FALSE
         /\ UNCHANGED <<settles, ended>>

\* object.ts onStart -> #inspect.
StartRead == /\ wake = "started"
             /\ RecoverFirst => ended
             /\ early' = (early \/ ~ended)
             /\ IF Fatal
                THEN Reset
                ELSE /\ wake' = IF ended THEN "open" ELSE "stepping"
                     /\ UNCHANGED <<settles, said, ended>>

StartSkip == /\ wake = "started"
             /\ RecoverFirst
             /\ ~ended
             /\ wake' = "stepping"
             /\ UNCHANGED <<settles, said, ended, early>>

\* exec.ts expire: count the attempt durably, then settle. It finishes, or it
\* resets the object (A3).
Settle == /\ wake = "stepping"
          /\ settles < LIMIT
          /\ settles' = settles + 1
          /\ \/ /\ wake' = "gaveup"
                /\ said' = TRUE
             \/ /\ wake' = "asleep"
                /\ said' = FALSE
          /\ UNCHANGED <<ended, early>>

GiveUp == /\ wake = "stepping"
          /\ settles = LIMIT
          /\ wake' = "gaveup"
          /\ said' = TRUE
          /\ UNCHANGED <<settles, ended, early>>

\* object.ts #inspect: storage.sync() before the read.
Sync == /\ wake = "gaveup"
        /\ SyncFirst
        /\ wake' = "kept"
        /\ ended' = TRUE
        /\ UNCHANGED <<settles, said, early>>

\* object.ts #step -> #inspect, once the command has ended.
StepRead == /\ \/ wake = "kept"
               \/ wake = "gaveup" /\ ~SyncFirst
            /\ early' = (early \/ ~ended)
            /\ IF Fatal
               THEN Reset
               ELSE /\ wake' = "open"
                    /\ ended' = said
                    /\ UNCHANGED <<settles, said>>

Open == wake = "open" /\ UNCHANGED vars

Next == Wake \/ StartRead \/ StartSkip \/ Settle \/ GiveUp \/ Sync \/ StepRead \/ Open

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

\* A tree is read only once what came before it is durable.
NoEarlyRead == ~early
\* The command's lock is released, for good.
Ends == <>[]ended
\* The Session opens and stays open.
Opens == <>[](wake = "open")
====
