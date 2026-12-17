---- MODULE Wake ----
EXTENDS Naturals
CONSTANTS Probe, Own, Join, Busy, Settle
VARIABLES ui, launched, serving, pending, stale, tabs, interrupted
vars == <<ui, launched, serving, pending, stale, tabs, interrupted>>

Init == /\ ui = "asleep" /\ launched = 0 /\ tabs = 0
        /\ serving = FALSE /\ pending = FALSE /\ stale = FALSE /\ interrupted = FALSE

Static == /\ ui = "asleep" /\ ui' = "app"
          /\ UNCHANGED <<launched, serving, pending, stale, tabs, interrupted>>

Open == /\ ui \in {"asleep","retry"}
        /\ ui' = "starting" /\ launched' = 1 /\ tabs' = 1 /\ pending' = TRUE
        /\ serving' = ~Probe
        /\ UNCHANGED <<stale,interrupted>>

Second == /\ ui = "starting" /\ tabs = 1 /\ tabs' = 2
          /\ launched' = IF Join /\ pending THEN launched ELSE launched + 1
          /\ UNCHANGED <<ui, serving, pending, stale, interrupted>>

Stop == /\ ui \in {"starting","live"}
        /\ ui' = "retry" /\ tabs' = 0 /\ launched' = 0 /\ serving' = FALSE /\ pending' = FALSE
        /\ stale' = (stale \/ ui = "starting")
        /\ UNCHANGED interrupted

Late == /\ stale /\ stale' = FALSE
        /\ pending' = (Own /\ pending)
        /\ UNCHANGED <<ui, serving, tabs, launched, interrupted>>

Finish == /\ ui = "starting" /\ pending /\ Settle
          /\ ui' \in {"live","retry"} /\ serving' = (ui' = "live")
          /\ pending' = FALSE /\ launched' = 0 /\ tabs' = 0
          /\ UNCHANGED <<stale,interrupted>>

Sleep == /\ (ui \in {"live","app"} \/ (ui = "starting" /\ ~Busy))
         /\ ui' = "asleep" /\ serving' = FALSE /\ pending' = FALSE /\ launched' = 0 /\ tabs' = 0
         /\ interrupted' = (interrupted \/ ui = "starting")
         /\ UNCHANGED stale

Remove == /\ ui # "gone" /\ ui' = "gone" /\ pending' = FALSE /\ serving' = FALSE
          /\ launched' = 0 /\ tabs' = 0
          /\ UNCHANGED <<stale,interrupted>>

Done == /\ ui = "gone" /\ UNCHANGED vars
Next == Static \/ Open \/ Second \/ Stop \/ Late \/ Finish \/ Sleep \/ Remove \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Finish)
Probed == serving => ui = "live"
Owned == ui = "starting" => pending
Shared == launched <= 1
Protected == interrupted = FALSE
Settles == (ui = "starting") ~> (ui # "starting")
====
