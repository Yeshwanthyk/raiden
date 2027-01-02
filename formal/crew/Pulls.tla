---- MODULE Pulls ----
EXTENDS Naturals
CONSTANTS Atomic, Keyed
VARIABLES ui, turns
vars == <<ui, turns>>

Init == ui = "failed" /\ turns = 0

Look == /\ ui = "failed" /\ ui' = IF Atomic THEN "waiting" ELSE "marked"
        /\ UNCHANGED turns

Record == ui = "marked" /\ ui' = "waiting" /\ UNCHANGED turns

Crash == ui = "marked" /\ ui' = "lost" /\ UNCHANGED turns

Claim == ui = "waiting" /\ ui' = "claimed" /\ UNCHANGED turns

Deliver == ui = "claimed" /\ ui' = "delivered" /\ turns' = turns + 1

Again == /\ ui = "delivered" /\ turns < 3
         /\ turns' = IF Keyed THEN turns ELSE turns + 1
         /\ UNCHANGED ui

Clear == ui = "delivered" /\ ui' = "cleared" /\ UNCHANGED turns

Done == ui \in {"lost", "cleared"} /\ UNCHANGED vars
Next == Look \/ Record \/ Crash \/ Claim \/ Deliver \/ Again \/ Clear \/ Done
Kept == ui \in {"lost", "cleared"} => turns > 0
Woken == turns <= 1
====
