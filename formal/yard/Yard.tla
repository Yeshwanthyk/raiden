---- MODULE Yard ----
CONSTANTS Inside, Lease, Patient, Asks, Honest, Ram
VARIABLES ui, folder, secret, link, said
vars == <<ui, folder, secret, link, said>>

Init == /\ ui = "asked" /\ folder = FALSE /\ secret = FALSE
        /\ link = "held" /\ said = "waiting"

Up == /\ ui = "asked" /\ link = "held"
      /\ ui' = IF Inside THEN "starting" ELSE "bare"
      /\ folder' = ~Inside
      /\ UNCHANGED <<secret, link, said>>

Hold == /\ ui = "bare" /\ link = "held" /\ ui' = "starting"
        /\ UNCHANGED <<folder, secret, link, said>>

Open == /\ ui = "starting" /\ link = "held" /\ ui' = "running"
        /\ folder' = TRUE /\ secret' = TRUE
        /\ UNCHANGED <<link, said>>

Stop == /\ link = "held" /\ link' = "closed"
        /\ UNCHANGED <<ui, folder, secret, said>>
Die == /\ link = "held" /\ link' = "cut"
       /\ UNCHANGED <<ui, folder, secret, said>>
Freeze == /\ link = "held" /\ link' = "frozen"
          /\ UNCHANGED <<ui, folder, secret, said>>

End == /\ ui' = "stopping" /\ secret' = (secret /\ ~Ram)
       /\ UNCHANGED <<folder, link, said>>
Notice == ui \in {"starting", "running"} /\ link \in {"closed", "cut"} /\ End
Expire == ui \in {"starting", "running"} /\ link = "frozen" /\ Lease /\ End
Fail == ui \in {"starting", "running"} /\ End

Remove == /\ ui = "stopping" /\ ui' = "gone" /\ folder' = FALSE /\ secret' = FALSE
          /\ UNCHANGED <<link, said>>

Slow == /\ ui = "stopping" /\ ~Patient /\ ui' = "orphan"
        /\ UNCHANGED <<folder, secret, link, said>>

Reboot == /\ ui \in {"starting", "running", "stopping"} /\ ui' = "off"
          /\ link' = "cut" /\ secret' = (secret /\ ~Ram)
          /\ UNCHANGED <<folder, said>>

Sweep == /\ ui \in {"off", "orphan", "bare"} /\ ui' = "gone"
         /\ folder' = FALSE /\ secret' = FALSE
         /\ UNCHANGED <<link, said>>

Blind == /\ ui = "running" /\ ~Asks /\ ui' = "robbed"
         /\ folder' = FALSE /\ secret' = FALSE
         /\ UNCHANGED <<link, said>>

Report == /\ link \in {"closed", "cut"} /\ said = "waiting" /\ ui /= "asked"
          /\ said' = IF ui = "gone" THEN "nothing" ELSE "left"
          /\ UNCHANGED <<ui, folder, secret, link>>

Silence == /\ link \in {"closed", "cut"} /\ said = "waiting" /\ ui /= "asked"
           /\ said' = IF Honest THEN "unknown" ELSE "nothing"
           /\ UNCHANGED <<ui, folder, secret, link>>

Done == ui \in {"asked", "bare", "gone", "off", "orphan", "robbed"} /\ UNCHANGED vars
Next == \/ Up \/ Hold \/ Open \/ Stop \/ Die \/ Freeze \/ Notice \/ Expire \/ Fail
        \/ Remove \/ Slow \/ Reboot \/ Sweep \/ Blind \/ Report \/ Silence \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Notice) /\ WF_vars(Expire) /\ WF_vars(Remove)

Owned == folder => ui \in {"starting", "running", "stopping", "off"}
Private == secret => ui = "running"
Spared == ui /= "robbed"
Told == said = "nothing" => ui = "gone"
Ends == (link /= "held" /\ ui /= "asked") ~> (ui \in {"gone", "off"})
====
