---- MODULE Memory ----
EXTENDS Naturals
CONSTANTS Fence, Clear, Gate, Once
VARIABLES revision, enabled, notes, tree, dirty, stale, duplicate, child, seen, merged
vars == <<revision,enabled,notes,tree,dirty,stale,duplicate,child,seen,merged>>
Init == /\ revision = 0 /\ enabled = FALSE /\ notes = 0 /\ tree = FALSE
        /\ dirty = FALSE /\ stale = FALSE /\ duplicate = FALSE /\ child = FALSE
        /\ seen = 0 /\ merged = 0
Advance == /\ revision < 7 /\ revision' = revision + 1
Toggle == /\ Advance /\ enabled' = ~enabled
          /\ UNCHANGED <<notes,tree,dirty,stale,duplicate,child,seen,merged>>
Note == /\ enabled /\ notes < 2 /\ Advance /\ notes' = notes + 1
        /\ seen' = revision
        /\ UNCHANGED <<enabled,tree,dirty,stale,duplicate,child,merged>>
Prepare == /\ enabled /\ notes = 2 /\ ~tree /\ merged' = revision
           /\ UNCHANGED <<revision,enabled,notes,tree,dirty,stale,duplicate,child,seen>>
Nap == /\ enabled /\ merged > 0 /\ revision < 7
       /\ IF Fence /\ merged # revision THEN UNCHANGED vars
          ELSE /\ Advance /\ tree' = TRUE /\ stale' = (merged # revision)
               /\ UNCHANGED <<enabled,notes,dirty,duplicate,child,seen,merged>>
Edit == /\ notes > 0 /\ Advance /\ tree' = (tree /\ ~Clear)
        /\ dirty' = tree' /\ UNCHANGED <<enabled,stale,duplicate,child,seen,merged>>
Correct == /\ Edit /\ UNCHANGED notes
Forget == /\ Edit /\ notes' = notes - 1
Retry == /\ enabled /\ seen > 0 /\ revision < 7
         /\ IF Once /\ seen # revision THEN UNCHANGED vars
            ELSE /\ Advance /\ notes' = notes+1 /\ duplicate' = (seen # revision)
                 /\ UNCHANGED <<enabled,tree,dirty,stale,child,seen,merged>>
Delegate == /\ enabled /\ revision < 7
            /\ IF Gate THEN UNCHANGED vars
               ELSE /\ Advance /\ child' = TRUE /\ notes' = notes+1
                    /\ UNCHANGED <<enabled,tree,dirty,stale,duplicate,seen,merged>>
Restart == UNCHANGED vars
Next == Toggle \/ Note \/ Prepare \/ Nap \/ Correct \/ Forget \/ Retry \/ Delegate \/ Restart
Fresh == ~stale
NoDerived == ~dirty
AtMostOnce == ~duplicate
Independent == ~child
====
