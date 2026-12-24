---- MODULE Handoff ----
EXTENDS Naturals
CONSTANTS Guard, Ack
VARIABLES ui, replaced, changed, premature, passed, copies, busy
vars == <<ui, replaced, changed, premature, passed, copies, busy>>

Init == /\ ui = "start" /\ copies = 0 /\ replaced = FALSE /\ changed = FALSE /\ premature = FALSE /\ passed = FALSE /\ busy = FALSE
Freeze == /\ ui = "start" /\ ui' = "work"
          /\ UNCHANGED <<replaced,changed,premature,passed,copies,busy>>
Retry == /\ ui = "work" /\ replaced' = ~Guard
         /\ UNCHANGED <<ui,changed,premature,passed,copies,busy>>
StartCheck == /\ ui = "work" /\ ui' = "checking"
              /\ UNCHANGED <<replaced,changed,premature,passed,copies,busy>>
Land == /\ ui = "checking" /\ ui' = "ready"
        /\ UNCHANGED <<replaced,changed,premature,passed,copies,busy>>
Edit == /\ ui \in {"checking","ready"} /\ changed' = TRUE
        /\ UNCHANGED <<ui,replaced,premature,passed,copies,busy>>
Repair == /\ (ui \in {"work","ready"} \/ (ui = "repair" /\ ~Guard))
          /\ ui' = IF ui = "repair" THEN "repeat" ELSE "repair"
          /\ UNCHANGED <<replaced,changed,premature,passed,copies,busy>>
File(direct) == /\ ui \in {"work","ready","repair","repeat"} /\ (direct \/ ~Guard)
                /\ ui' = "filed" /\ premature' = ~direct
                /\ passed' = (ui = "ready" /\ (~changed \/ ~Guard))
                /\ UNCHANGED <<replaced,changed,copies,busy>>
Execute == /\ ui = "work" /\ busy' = ~Guard
           /\ UNCHANGED <<ui,replaced,changed,premature,passed,copies>>
Deliver == /\ ui \in {"filed","read"} /\ copies < 2
           /\ ui' = "read" /\ copies' = IF Guard THEN 1 ELSE copies+1
           /\ UNCHANGED <<replaced,changed,premature,passed,busy>>
Confirm == /\ ui = "read" /\ Ack /\ ui' = "done"
           /\ UNCHANGED <<replaced,changed,premature,passed,copies,busy>>
Done == /\ ui = "done" /\ UNCHANGED vars
Next == Repair \/ Freeze \/ Retry \/ StartCheck \/ Land \/ Edit \/ (\E d \in BOOLEAN : File(d)) \/ Execute \/ Deliver \/ Confirm \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Deliver) /\ WF_vars(Confirm)
Bounded == ui # "repeat"
Stable == ~replaced
Direct == ~premature
Current == passed => ~changed
Once == copies <= 1
Available == ~busy
Returns == (ui = "filed") ~> (ui = "done")
====
