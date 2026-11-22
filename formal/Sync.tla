---- MODULE Sync ----
\* I2: the Workspace is the only authority for files. A container's changes
\* come back over the Workspace at most once, and never over a Workspace write
\* made after that container command started (docs/plan.md, docs/model.md §I2).
\*
\* One Session DO. Actors: the file tools (workspace.ts createWorkspaceTools and
\* exec.ts shellTool), the container tool (exec.ts containerTool), the serve
\* tool and preview route (exec.ts serveTool, object.ts #preview), ship's commit
\* (fold.ts ship_started / ship_committed), the exec_deadline job (object.ts
\* #step), and a DO restart.
\*
\* `tool` is the chart variable: where the container tool call stands.
\*
\* Library assumptions (@cloudflare/computer 0.11.4, stated, checked by
\* conform only through raiden's calls):
\*   A1 a pull applies every container change since the fetch cursor and
\*      overwrites the Workspace file with no conflict check
\*      (dist/index.js applyFileEntry); a failed pull leaves the changes
\*      pending and the next pull that completes applies them (README
\*      "Resuming an incomplete sync").
\*   A2 a push sends every Workspace write since the push cursor, so after it
\*      the container holds the newer write and a later pull of that path
\*      brings the same bytes back.
\*   A3 destroying the container drops its pending changes: the next pull
\*      rejects with ESYNC_LOST, then syncs the new, empty container.
\*   A4 pi runs a sequential tool alone (executionMode "sequential"), so a
\*      file write's check and its write are never split by the container tool.
EXTENDS Naturals
CONSTANTS Fix
VARIABLES lock, tool, box, proc, stale, lost
vars == <<lock, tool, box, proc, stale, lost>>

\* lock:  fold.ts Ready.lock tag (free, exec, commit).
\* tool:  the container tool call: idle, taken (exec_started logged), running
\*        (copy pushed, process spawned), ended (event stream closed), failed
\*        (exec threw), cut (DO restarted under it; pi reports it cut).
\* box:   the container holds changes not yet in the Workspace (dirty).
\* proc:  a process the container tool started is still live.
\* stale: the Workspace holds a write newer than the container's copy.
\* lost:  harm. A pull applied container changes over that newer write.

Init == /\ lock = "free"
        /\ tool = "idle"
        /\ box = "clean"
        /\ proc = "none"
        /\ stale = FALSE
        /\ lost = FALSE

\* One pull that completes (A1).
Pulled == /\ lost' = (lost \/ (box = "dirty" /\ stale))
          /\ box' = "clean"

\* fold.ts decide(write): go only while the lock is free. workspace.ts and
\* shellTool call it as `writable()` before each write.
Write == /\ lock = "free"
         /\ stale' = (box = "dirty")
         /\ UNCHANGED <<lock, tool, box, proc, lost>>

\* exec.ts containerTool: host.take -> object.ts #take -> decide(exec)
\* -> exec_started. fold.ts exec_started needs the lock free.
Take == /\ tool = "idle"
        /\ lock = "free"
        /\ lock' = "exec"
        /\ tool' = "taken"
        /\ UNCHANGED <<box, proc, stale, lost>>

\* workspace.runtime.exec: #pushForExec, then spawn (dist/index.js:8727).
Spawn == /\ tool = "taken"
         /\ tool' = "running"
         /\ proc' = "live"
         /\ stale' = FALSE
         /\ UNCHANGED <<lock, box, lost>>

\* The command writes files in the container.
Change == /\ proc = "live"
          /\ box' = "dirty"
          /\ UNCHANGED <<lock, tool, proc, stale, lost>>

\* The process exits or is killed; withPostPull runs one pull before the
\* stream closes (dist/index.js:7584). The pull may fail and stay pending.
Exit == /\ tool = "running"
        /\ tool' = "ended"
        /\ proc' = "none"
        /\ \/ Pulled
           \/ UNCHANGED <<box, lost>>
        /\ UNCHANGED <<lock, stale>>

\* workspace.runtime.exec or the stream throws (push, spawn or transport).
Fail == /\ tool \in {"taken", "running"}
        /\ tool' = "failed"
        /\ UNCHANGED <<lock, box, proc, stale, lost>>

\* exec.ts settle: killExec, then one pull. On "lost" the finalizer restarts
\* the container (A3), so no pending change can land later.
Settled(restart) == /\ proc' = "none"
                    /\ \/ Pulled
                       \/ /\ lost' = lost
                          /\ box' = IF restart THEN "clean" ELSE box

\* exec.ts containerTool after the stream ends: the finalizer, then
\* host.release -> exec_ended. Without Fix the tool released at once.
Release == /\ tool = "ended"
           /\ IF Fix THEN Settled(TRUE) ELSE UNCHANGED <<box, proc, lost>>
           /\ lock' = "free"
           /\ tool' = "idle"
           /\ UNCHANGED stale

\* exec.ts containerTool catch: settle, the finalizer, host.release.
Recover == /\ tool = "failed"
           /\ Settled(Fix)
           /\ lock' = "free"
           /\ tool' = "idle"
           /\ UNCHANGED stale

\* exec_deadline past DEADLINE while the tool runs: killExec.
Kill == /\ tool = "running"
        /\ proc = "live"
        /\ proc' = "none"
        /\ UNCHANGED <<lock, tool, box, stale, lost>>

\* The DO restarts. The lock is in the log; the tool call is gone and the
\* container process may still run.
Restart == /\ tool \in {"taken", "running", "ended", "failed"}
           /\ tool' = "cut"
           /\ UNCHANGED <<lock, box, proc, stale, lost>>

\* object.ts #step exec_deadline with no tool running: settle, destroy the
\* container, then reconcile -> exec_ended (fold.ts reconcile).
Reconcile == /\ tool = "cut"
             /\ lock = "exec"
             /\ Settled(TRUE)
             /\ box' = "clean"
             /\ lock' = "free"
             /\ tool' = "idle"
             /\ UNCHANGED stale

\* exec.ts serveTool and object.ts #preview: decide(serve | preview) goes
\* unless a container command holds the lock; then Workspace.push (A2).
Push == /\ lock # "exec"
        /\ stale' = FALSE
        /\ UNCHANGED <<lock, tool, box, proc, lost>>

\* fold.ts ship_started (refused while a turn, so the tool, is busy) and
\* ship_committed / ship_failed.
Ship == /\ tool = "idle"
        /\ lock = "free"
        /\ lock' = "commit"
        /\ UNCHANGED <<tool, box, proc, stale, lost>>

Committed == /\ lock = "commit"
             /\ lock' = "free"
             /\ UNCHANGED <<tool, box, proc, stale, lost>>

Next == \/ Write \/ Take \/ Spawn \/ Change \/ Exit \/ Fail \/ Release
        \/ Recover \/ Kill \/ Restart \/ Reconcile \/ Push \/ Ship \/ Committed

\* Harm: a file edit is overwritten by an older container copy.
NoLostWrite == ~lost

\* fold.ts exec_started / exec_ended: the tool holds the lock from take to release.
Held == tool \in {"taken", "running", "ended", "failed", "cut"} => lock = "exec"
====
