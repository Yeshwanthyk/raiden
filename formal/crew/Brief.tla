---- MODULE Brief ----
EXTENDS Naturals
CONSTANTS Late, Freeze, Refuse
VARIABLES ui, rules, read, frozen, due, sent, same
vars == <<ui, rules, read, frozen, due, sent, same>>
None == 9

Init == /\ ui = "asked" /\ rules = 0 /\ read = None /\ frozen = None
        /\ due = None /\ sent = None /\ same = TRUE

Owner == /\ rules < 2 /\ rules' = rules + 1
         /\ UNCHANGED <<ui, read, frozen, due, sent, same>>

Resolve == /\ ui = "asked" /\ ui' = "resolved"
           /\ read' = rules
           /\ UNCHANGED <<rules, frozen, due, sent, same>>

Compose == /\ ui = "resolved" /\ ui' = "frozen"
           /\ frozen' = IF Late THEN rules ELSE read
           /\ due' = rules
           /\ UNCHANGED <<rules, read, sent, same>>

Deliver == /\ ui = "frozen" /\ ui' = "sent"
           /\ sent' = frozen
           /\ same' = (same /\ (sent = None \/ sent = frozen))
           /\ UNCHANGED <<rules, read, frozen, due>>

Retry == /\ ui = "sent" /\ ui' = "frozen"
         /\ frozen' = IF Freeze THEN frozen ELSE rules
         /\ due' = IF Freeze THEN due ELSE rules
         /\ UNCHANGED <<rules, read, sent, same>>

Clone == /\ ui = "sent" /\ ui' = "base"
         /\ UNCHANGED <<rules, read, frozen, due, sent, same>>

Down == /\ ui = "sent" /\ ui' = IF Refuse THEN "sent" ELSE "main"
        /\ UNCHANGED <<rules, read, frozen, due, sent, same>>

Done == /\ ui \in {"base", "main"} /\ UNCHANGED vars
Next == Owner \/ Resolve \/ Compose \/ Deliver \/ Retry \/ Clone \/ Down \/ Done
Current == frozen = due
Same == same
Based == ui /= "main"
====
