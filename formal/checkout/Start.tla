---- MODULE Start ----
EXTENDS Naturals
CONSTANTS Known, Fresh, Join, Own, Order, Remember, Settle
VARIABLES ui, prompt, cancelled, known, running, whole, ready, attempt, clones, old, stopping, a, b, blind, spoiled
vars == <<ui, prompt, cancelled, known, running, whole, ready, attempt, clones, old, stopping, a, b, blind, spoiled>>

Init == /\ ui = "probing" /\ prompt = "queued" /\ cancelled = FALSE /\ known = FALSE
        /\ running = TRUE /\ whole = FALSE /\ ready = FALSE /\ attempt = FALSE /\ clones = 0
        /\ old = FALSE /\ stopping = FALSE /\ a = "idle" /\ b = "idle"
        /\ blind = FALSE /\ spoiled = FALSE

Release(t, to) == IF t = "wait" THEN to ELSE t
Kept == cancelled /\ Remember

Answered == /\ ui = "probing" /\ ~Kept
            /\ ui' = "warming" /\ prompt' = "running" /\ known' = TRUE
            /\ running' = TRUE /\ attempt' = TRUE /\ clones' = 1
            /\ UNCHANGED <<cancelled, whole, ready, old, stopping, a, b, blind, spoiled>>

Unanswered == /\ ui = "probing" /\ ~Kept
              /\ running' = TRUE /\ attempt' = TRUE /\ clones' = 1
              /\ ui' = IF Known THEN "cloning" ELSE "warming"
              /\ prompt' = IF Known THEN prompt ELSE "running"
              /\ UNCHANGED <<cancelled, known, whole, ready, old, stopping, a, b, blind, spoiled>>

Cancel == /\ ui \in {"probing","cloning"} /\ ~cancelled
          /\ cancelled' = TRUE /\ running' = FALSE
          /\ UNCHANGED <<ui, prompt, known, whole, ready, attempt, clones, old, stopping, a, b, blind, spoiled>>

Withdraw == /\ ui = "probing" /\ Kept
            /\ ui' = "stopped" /\ prompt' = "ended" /\ known' = TRUE
            /\ UNCHANGED <<cancelled, running, whole, ready, attempt, clones, old, stopping, a, b, blind, spoiled>>

Message == /\ ui = "stopped"
           /\ ui' = "lost" /\ prompt' = "running" /\ cancelled' = FALSE
           /\ UNCHANGED <<known, running, whole, ready, attempt, clones, old, stopping, a, b, blind, spoiled>>

Runs == ready /\ running /\ (~Fresh \/ ~attempt)
Joins == attempt /\ ~Runs
Called == IF Runs THEN "done" ELSE "wait"
Wake == /\ blind' = (blind \/ (Runs /\ ~whole))
        /\ attempt' = (attempt \/ ~Runs)
        /\ clones' = IF Runs THEN clones ELSE IF Joins THEN (IF Join THEN clones ELSE 2) ELSE 1
        /\ ready' = IF Runs THEN ready ELSE (ready /\ ~Fresh)
        /\ running' = (running \/ (~Runs /\ ~(Order /\ stopping)))
        /\ ui' = IF ~Runs /\ ui = "lost" THEN "warming" ELSE ui
        /\ UNCHANGED <<prompt, cancelled, known, whole, old, stopping, spoiled>>

Works == ui \in {"warming","usable","lost"}
CallA == /\ Works /\ a = "idle" /\ a' = Called /\ Wake /\ UNCHANGED b
CallB == /\ Works /\ b = "idle" /\ b' = Called /\ Wake /\ UNCHANGED a

Again == /\ (a \in {"done","failed"} \/ b \in {"done","failed"})
         /\ a' = IF a \in {"done","failed"} THEN "idle" ELSE a
         /\ b' = IF b \in {"done","failed"} THEN "idle" ELSE b
         /\ UNCHANGED <<ui, prompt, cancelled, known, running, whole, ready, attempt, clones, old, stopping, blind, spoiled>>

Finish == /\ Settle /\ attempt /\ (Order => ~stopping) /\ ~(ui = "cloning" /\ cancelled)
          /\ attempt' = FALSE /\ clones' = 0 /\ running' = TRUE /\ whole' = TRUE /\ ready' = TRUE
          /\ ui' = "usable" /\ prompt' = "running" /\ known' = (known \/ ui = "cloning")
          /\ a' = Release(a, "done") /\ b' = Release(b, "done")
          /\ UNCHANGED <<cancelled, old, stopping, blind, spoiled>>

Fail == /\ Settle /\ attempt
        /\ attempt' = FALSE /\ clones' = 0
        /\ ui' = IF ui = "cloning" THEN "stopped" ELSE "lost"
        /\ prompt' = IF ui = "cloning" THEN "ended" ELSE prompt
        /\ known' = (known \/ ui = "cloning")
        /\ running' = FALSE /\ whole' = FALSE
        /\ a' = Release(a, "failed") /\ b' = Release(b, "failed")
        /\ UNCHANGED <<cancelled, ready, old, stopping, blind, spoiled>>

Die == /\ running /\ ui \in {"usable","warming"} /\ ~attempt
       /\ running' = FALSE /\ whole' = FALSE /\ ui' = "lost"
       /\ UNCHANGED <<prompt, cancelled, known, ready, attempt, clones, old, stopping, a, b, blind, spoiled>>

Stop == /\ Works /\ ~stopping /\ ~old
        /\ ui' = "stopped" /\ prompt' = "ended" /\ stopping' = TRUE
        /\ running' = FALSE /\ whole' = FALSE /\ ready' = FALSE
        /\ old' = attempt /\ attempt' = FALSE /\ clones' = 0
        /\ a' = Release(a, "orphan") /\ b' = Release(b, "orphan")
        /\ UNCHANGED <<cancelled, known, blind, spoiled>>

Stopped == /\ stopping /\ stopping' = FALSE
           /\ spoiled' = (spoiled \/ (attempt /\ running))
           /\ running' = FALSE /\ whole' = FALSE
           /\ UNCHANGED <<ui, prompt, cancelled, known, ready, attempt, clones, old, a, b, blind>>

Late == /\ old /\ old' = FALSE
        /\ running' = (running \/ ~Own)
        /\ ready' = (ready \/ ~Own)
        /\ a' = IF a = "orphan" THEN "failed" ELSE a
        /\ b' = IF b = "orphan" THEN "failed" ELSE b
        /\ UNCHANGED <<ui, prompt, cancelled, known, whole, attempt, clones, stopping, blind, spoiled>>

Next == Answered \/ Unanswered \/ Cancel \/ Withdraw \/ Message \/ CallA \/ CallB \/ Again
        \/ Finish \/ Fail \/ Die \/ Stop \/ Stopped \/ Late
Spec == Init /\ [][Next]_vars /\ WF_vars(Finish \/ Fail) /\ WF_vars(Stopped) /\ WF_vars(Late)

Instructed == prompt = "running" => known
Whole == ~blind
Shared == clones <= 1
Rest == ui = "stopped" => ~running
Spared == ~spoiled
Withdrawn == cancelled => prompt # "running"
Settles == (a \in {"wait","orphan"}) ~> (a \notin {"wait","orphan"})
====
