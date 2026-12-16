---- MODULE Review ----
EXTENDS Naturals
CONSTANTS Gate, Bind, Unique
VARIABLES ui, reviewed, silent, answers, pending
vars == <<ui, reviewed, silent, answers, pending>>

Init == /\ ui = "request" /\ reviewed = FALSE /\ silent = FALSE
        /\ answers = 0 /\ pending = FALSE

Report == /\ ui = "request"
          /\ ui' = IF Gate THEN "screen" ELSE "desk"
          /\ UNCHANGED <<reviewed, silent, answers, pending>>

Escalate == /\ ui = "screen" /\ ~pending
            /\ ui' = "desk" /\ reviewed' = TRUE
            /\ UNCHANGED <<silent, answers, pending>>

Begin == /\ ui \in {"screen", "desk"} /\ ~pending
         /\ pending' = TRUE
         /\ UNCHANGED <<ui, reviewed, silent, answers>>

Finish == /\ pending /\ pending' = FALSE
          /\ ui' = "done"
          /\ answers' = IF Unique /\ ui = "done" THEN answers ELSE answers + 1
          /\ UNCHANGED <<reviewed, silent>>

Retry == /\ ui = "desk" /\ pending
         /\ ui' = "done" /\ answers' = answers + 1
         /\ UNCHANGED <<reviewed, silent, pending>>

Steer == /\ ui \in {"screen", "desk"}
         /\ ui' = IF Bind THEN ui ELSE "done"
         /\ silent' = ~Bind
         /\ UNCHANGED <<reviewed, answers, pending>>

Done == /\ ui = "done" /\ ~pending /\ UNCHANGED vars
Next == Report \/ Escalate \/ Begin \/ Finish \/ Retry \/ Steer \/ Done
Screened == ui = "desk" => reviewed
Explicit == ~silent
Once == answers <= 1
====
