---- MODULE Fetch ----
EXTENDS Naturals
CONSTANTS Last, Full, Lazy
VARIABLES ui, commits, files, fill, old, again
vars == <<ui, commits, files, fill, old, again>>

Init == /\ ui = "fetching" /\ commits = "none" /\ files = "loading"
        /\ fill = "off" /\ old = "off" /\ again = FALSE

Over == {"off","done","failed"}
Copying == IF Last THEN "pack" ELSE "open"

Commits == /\ ui = "fetching" /\ commits = "none"
           /\ commits' = IF Full THEN "all" ELSE "tip"
           /\ UNCHANGED <<ui, files, fill, old, again>>

Loaded == /\ files = "loading" /\ files' \in {"got","failed"}
          /\ UNCHANGED <<ui, commits, fill, old, again>>

Place == /\ commits # "none" /\ files = "got" /\ files' = Copying
         /\ UNCHANGED <<ui, commits, fill, old, again>>

Placed == /\ files \in {"pack","open"} /\ files' = "done"
          /\ UNCHANGED <<ui, commits, fill, old, again>>

Ready == /\ ui = "fetching" /\ commits # "none"
         /\ (files = "done" \/ (Lazy /\ files = "failed"))
         /\ ui' = "usable" /\ fill' = "loading"
         /\ UNCHANGED <<commits, files, old, again>>

FillLoaded == /\ fill = "loading" /\ fill' \in {"got","failed"}
              /\ UNCHANGED <<ui, commits, files, old, again>>
FillPlace == /\ fill = "got" /\ fill' = Copying
             /\ UNCHANGED <<ui, commits, files, old, again>>
Filled == /\ fill \in {"pack","open"} /\ fill' = "done" /\ ui' = "filled"
          /\ UNCHANGED <<commits, files, old, again>>

Again == /\ ui \in {"usable","filled"} /\ ~again /\ again' = TRUE
         /\ ui' = "fetching" /\ commits' = "none" /\ files' = "loading"
         /\ fill' = "off" /\ old' = IF fill \in {"pack","open"} THEN "bare" ELSE fill

OldLoaded == /\ old = "loading" /\ old' \in {"got","failed"}
             /\ UNCHANGED <<ui, commits, files, fill, again>>
OldPlace == /\ old = "got" /\ old' = IF ui = "fetching" THEN "failed" ELSE Copying
            /\ UNCHANGED <<ui, commits, files, fill, again>>
OldPlaced == /\ old \in {"pack","open","bare"} /\ old' = "done"
             /\ UNCHANGED <<ui, commits, files, fill, again>>

Next == Commits \/ Loaded \/ Place \/ Placed \/ Ready \/ FillLoaded \/ FillPlace \/ Filled
        \/ Again \/ OldLoaded \/ OldPlace \/ OldPlaced
        \/ (ui = "filled" /\ again /\ old \in Over /\ UNCHANGED vars)
        \/ (ui = "usable" /\ again /\ fill = "failed" /\ old \in Over /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Commits) /\ WF_vars(Loaded) /\ WF_vars(Place)
        /\ WF_vars(Placed) /\ WF_vars(Ready)

Readable == files # "open" /\ fill # "open" /\ old # "open"
History == ui # "fetching" => commits = "all"
Starts == (ui = "fetching") ~> (ui # "fetching")
====
