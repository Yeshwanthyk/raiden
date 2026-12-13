---- MODULE Desk ----
EXTENDS Naturals
CONSTANTS Tabs, Guard
VARIABLES ui, pending, seen, replaced, wrong
vars == <<ui, pending, seen, replaced, wrong>>

Init == /\ ui = [t \in Tabs |-> "feed"]
        /\ pending = 1
        /\ seen = [t \in Tabs |-> 0]
        /\ replaced = FALSE
        /\ wrong = FALSE

Read(t) == /\ ui[t] = "feed"
           /\ ui' = [ui EXCEPT ![t] = IF pending = 0 THEN "reply" ELSE "answer"]
           /\ seen' = [seen EXCEPT ![t] = pending]
           /\ UNCHANGED <<pending, replaced, wrong>>

Ask == /\ ~replaced
       /\ replaced' = TRUE
       /\ pending' = 2
       /\ UNCHANGED <<ui, seen, wrong>>

Send(t) == /\ ui[t] \in {"answer", "reply"}
           /\ LET current == seen[t] = pending
                  post == seen[t] = 0
                  ok == current \/ (post /\ ~Guard)
              IN /\ ui' = [ui EXCEPT ![t] = IF post THEN (IF ok THEN "posted" ELSE "blocked")
                                           ELSE (IF ok THEN "sent" ELSE "moved")]
                 /\ pending' = IF ok THEN 0 ELSE pending
                 /\ wrong' = (wrong \/ (ok /\ ~current))
           /\ UNCHANGED <<seen, replaced>>

Done == /\ \A t \in Tabs : ui[t] \in {"posted","blocked","sent","moved"}
        /\ UNCHANGED vars

Next == (\E t \in Tabs : Read(t) \/ Send(t)) \/ Ask \/ Done
OnlyCurrent == ~wrong
====
