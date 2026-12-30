---- MODULE Handoff ----
EXTENDS Naturals
CONSTANTS Guard, Ack, Recover
VARIABLES ui, replaced, changed, failed, premature, passed, refusals, unwarned, copies, busy
vars == <<ui, replaced, changed, failed, premature, passed, refusals, unwarned, copies, busy>>

Init == /\ ui = "start" /\ copies = 0 /\ refusals = 0 /\ replaced = FALSE /\ changed = FALSE /\ failed = FALSE
        /\ premature = FALSE /\ passed = FALSE /\ unwarned = FALSE /\ busy = FALSE
Freeze == /\ ui = "start" /\ ui' = "work"
          /\ UNCHANGED <<replaced,changed,failed,premature,passed,refusals,unwarned,copies,busy>>
Retry == /\ ui = "work" /\ replaced' = ~Guard
         /\ UNCHANGED <<ui,changed,failed,premature,passed,refusals,unwarned,copies,busy>>
StartCheck == /\ ui = "work" /\ ui' = "checking"
              /\ UNCHANGED <<replaced,changed,failed,premature,passed,refusals,unwarned,copies,busy>>
Land == /\ ui = "checking" /\ ui' = "ready" /\ failed' \in BOOLEAN
        /\ UNCHANGED <<replaced,changed,premature,passed,refusals,unwarned,copies,busy>>
Edit == /\ ui \in {"checking","ready"} /\ changed' = TRUE
        /\ UNCHANGED <<ui,replaced,failed,premature,passed,refusals,unwarned,copies,busy>>
Bad == ui = "ready" /\ (failed \/ changed)
\* The host refuses a "done" claim on a failed or stale check. The refusal is saved with the assignment.
Refuse == /\ Bad /\ refusals = 0
          /\ ui' = "refused" /\ refusals' = 1
          /\ UNCHANGED <<replaced,changed,failed,premature,passed,unwarned,copies,busy>>
\* A restart runs the refused call again.
Replay == /\ ui = "refused" /\ refusals < 2
          /\ refusals' = IF Guard THEN refusals ELSE refusals+1
          /\ UNCHANGED <<ui,replaced,changed,failed,premature,passed,unwarned,copies,busy>>
Rework == /\ ui = "refused" /\ ui' = "work" /\ changed' = FALSE /\ failed' = FALSE
          /\ UNCHANGED <<replaced,premature,passed,refusals,unwarned,copies,busy>>
Repair == /\ (ui \in {"work","ready"} \/ (ui = "refused" /\ Recover) \/ (ui = "repair" /\ ~Guard))
          /\ ui' = IF ui = "repair" THEN "repeat" ELSE "repair"
          /\ UNCHANGED <<replaced,changed,failed,premature,passed,refusals,unwarned,copies,busy>>
\* Without recovery, a child that stops after a refusal leaves nothing for its parent.
Quit == /\ ui = "refused" /\ ~Recover /\ ui' = "lost"
        /\ UNCHANGED <<replaced,changed,failed,premature,passed,refusals,unwarned,copies,busy>>
File(direct, claim) == /\ ui \in {"work","ready","refused","repair","repeat"} /\ (direct \/ ~Guard)
                       /\ (~(claim /\ Bad /\ refusals = 0) \/ ~Guard)
                       /\ ui' = "filed" /\ premature' = ~direct
                       /\ unwarned' = (claim /\ Bad /\ refusals = 0)
                       /\ passed' = (ui = "ready" /\ (~Bad \/ ~Guard))
                       /\ UNCHANGED <<replaced,changed,failed,refusals,copies,busy>>
Execute == /\ ui = "work" /\ busy' = ~Guard
           /\ UNCHANGED <<ui,replaced,changed,failed,premature,passed,refusals,unwarned,copies>>
Deliver == /\ ui \in {"filed","read"} /\ copies < 2
           /\ ui' = "read" /\ copies' = IF Guard THEN 1 ELSE copies+1
           /\ UNCHANGED <<replaced,changed,failed,premature,passed,refusals,unwarned,busy>>
Confirm == /\ ui = "read" /\ Ack /\ ui' = "done"
           /\ UNCHANGED <<replaced,changed,failed,premature,passed,refusals,unwarned,copies,busy>>
Done == /\ ui \in {"done","lost"} /\ UNCHANGED vars
Finish == Land \/ Refuse \/ Repair \/ Quit \/ (\E d, c \in BOOLEAN : File(d, c))
Next == Finish \/ Freeze \/ Retry \/ StartCheck \/ Edit \/ Replay \/ Rework \/ Execute \/ Deliver \/ Confirm \/ Done
\* A turn always ends, and only a refusal, which happens once, sends a child back to work.
Spec == Init /\ [][Next]_vars /\ WF_vars(Freeze) /\ WF_vars(Finish) /\ WF_vars(Deliver) /\ WF_vars(Confirm)
Bounded == ui # "repeat"
Stable == ~replaced
Direct == ~premature
Current == passed => ~changed /\ ~failed
Single == refusals <= 1
Warned == ~unwarned
Once == copies <= 1
Available == ~busy
Returns == (ui = "filed") ~> (ui = "done")
Delivered == (ui = "start") ~> (ui = "done")
====
