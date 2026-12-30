---- MODULE Memory ----
\* Per-session memory indexing, compaction, edit invalidation, reset scoping,
\* and fork isolation in Session DO SQLite (src/session/memory/).
\*
\* `phase` is the chart variable: where the session's memory lifecycle stands.
\*
\* Library assumptions (pi-durable 1.10.0, checked by code inspection):
\*   A1 pi-durable never deletes committed entries; edits are appended as
\*      omit/replace records and applied by deriveContext.
\*   A2 CompactionTask calls beforeCompact in `select`; returning undefined
\*      falls back to native summarization, while returning { kind: "decline" }
\*      skips compaction.
\*   A3 Background compaction writes go through admission and can settle stale.
\*   A4 Session.beginFork imports remapped EntryIds into a fresh DO.
\*
\* Each constant is one guard; a config that turns one off models code without it.
\*   InvalidateOnEdit  edits invalidate cached checkpoints and indexed items.
\*   KeyByCut          checkpoints are immutable per (scope, firstKept); stale
\*                     writes cannot corrupt active checkpoints.
\*   ResetOnFork       beginFork resets memory_state/memory_items/memory_checkpoints.
\*   StaticTools       memory_recall/memory_zoom and preamble stay static (no
\*                     pi.system patch between compactions).
EXTENDS Naturals
CONSTANTS InvalidateOnEdit, KeyByCut, ResetOnFork, StaticTools
VARIABLES phase, entries, cursor, edited, resetDone, ckpt, servedBad, cacheBusted, blocked
vars == <<phase, entries, cursor, edited, resetDone, ckpt, servedBad, cacheBusted, blocked>>

Init == /\ phase = "idle"
        /\ entries = 1
        /\ cursor = 0
        /\ edited = FALSE
        /\ resetDone = FALSE
        /\ ckpt = "none"
        /\ servedBad = FALSE
        /\ cacheBusted = FALSE
        /\ blocked = FALSE

\* Background memory host job indexes committed entries without touching pi.system.
IndexStart == /\ phase = "idle"
              /\ cursor < entries
              /\ phase' = "indexing"
              /\ cacheBusted' = (cacheBusted \/ ~StaticTools)
              /\ UNCHANGED <<entries, cursor, edited, resetDone, ckpt, servedBad, blocked>>

IndexDone == /\ phase = "indexing"
             /\ cursor' = entries
             /\ phase' = "idle"
             /\ ckpt' = IF ckpt = "none" /\ ~edited /\ ~resetDone THEN "valid" ELSE ckpt
             /\ UNCHANGED <<entries, edited, resetDone, servedBad, cacheBusted, blocked>>

\* A new entry arrives (normal turn).
AppendEntry == /\ phase = "idle"
               /\ entries < 2
               /\ entries' = entries + 1
               /\ UNCHANGED <<phase, cursor, edited, resetDone, ckpt, servedBad, cacheBusted, blocked>>

\* An edit omits or replaces an earlier entry.
ApplyEdit == /\ phase = "idle"
             /\ ~edited
             /\ edited' = TRUE
             /\ ckpt' = IF InvalidateOnEdit THEN "none"
                        ELSE IF ckpt = "valid" THEN "stale_edit" ELSE ckpt
             /\ UNCHANGED <<phase, entries, cursor, resetDone, servedBad, cacheBusted, blocked>>

\* A pi.reset advances scope_start_id.
ApplyReset == /\ phase = "idle"
              /\ ~resetDone
              /\ resetDone' = TRUE
              /\ ckpt' = IF KeyByCut THEN "none"
                         ELSE IF ckpt = "valid" THEN "stale_scope" ELSE ckpt
              /\ UNCHANGED <<phase, entries, cursor, edited, servedBad, cacheBusted, blocked>>

\* CompactionTask enters select -> beforeCompact, which never declines. On a cache miss
\* it reads every indexed item in the scope before the cut.
CompactStart == /\ phase = "idle"
                /\ phase' = "compacting"
                /\ UNCHANGED <<entries, cursor, edited, resetDone, ckpt, servedBad, cacheBusted, blocked>>

\* beforeCompact returns the cached checkpoint for this cut if it is valid. Otherwise it rebuilds
\* one from the source items, never from an earlier checkpoint, or returns undefined (native
\* fallback) when the index has not reached the cut. A rebuild serves no cached references, so it
\* leaves ckpt and servedBad alone.
CompactFinish == /\ phase = "compacting"
                 /\ phase' = "ready"
                 /\ servedBad' = (servedBad \/ ckpt \in {"stale_edit", "stale_scope", "parent_ref"})
                 /\ UNCHANGED <<entries, cursor, edited, resetDone, ckpt, cacheBusted, blocked>>

\* Background compaction settles stale (no marker placed, live context unchanged).
CompactStale == /\ phase = "compacting"
                /\ phase' = "idle"
                /\ ckpt' = IF KeyByCut THEN ckpt ELSE "stale_scope"
                /\ UNCHANGED <<entries, cursor, edited, resetDone, servedBad, cacheBusted, blocked>>

\* Session.beginFork imports remapped EntryIds into a fresh Session DO.
ForkSession == /\ phase \in {"idle", "ready"}
               /\ phase' = "forked"
               /\ cursor' = IF ResetOnFork THEN 0 ELSE cursor
               /\ ckpt' = IF ResetOnFork THEN "none"
                          ELSE IF ckpt # "none" THEN "parent_ref" ELSE "none"
               /\ servedBad' = (servedBad \/ (~ResetOnFork /\ cursor > 0))
               /\ UNCHANGED <<entries, edited, resetDone, cacheBusted, blocked>>

Done == phase \in {"ready", "forked"} /\ UNCHANGED vars

Next == IndexStart \/ IndexDone \/ AppendEntry \/ ApplyEdit \/ ApplyReset
     \/ CompactStart \/ CompactFinish \/ CompactStale \/ ForkSession \/ Done

Spec == Init /\ [][Next]_vars
     /\ WF_vars(IndexStart)
     /\ WF_vars(IndexDone)
     /\ WF_vars(CompactStart)
     /\ SF_vars(CompactFinish)

NoStaleOrDanglingRef == ~servedBad
NoCacheBust == ~cacheBusted
NoCompactionBlock == ~blocked
ReachesTerminal == <>(phase \in {"ready", "forked"})
====
