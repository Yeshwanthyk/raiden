---- MODULE Sync ----
\* I2: the Workspace is the only authority for files. A container's changes
\* come back over the Workspace at most once, and never over a Workspace write
\* made after that container command started (docs/plan.md, docs/model.md §I2).
\* While a container command holds the lock, nothing else changes the
\* container's copy.
\*
\* One Session DO. Actors: the file tools (workspace.ts createWorkspaceTools and
\* exec.ts shellTool), the container tool (exec.ts containerTool), the serve
\* tool and preview route (exec.ts serveTool, object.ts #preview), ship's commit
\* (fold.ts ship_started / ship_committed), the exec_deadline job (object.ts
\* #step -> exec.ts deadline), and a DO restart.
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
\*   A5 push and pull run block by block, each block serialized on the
\*      backend (dist/index.js #syncBlocks, #serialize), so a push or pull that
\*      started keeps landing blocks after other calls; a pull block fetched
\*      before a destroy can still apply after it.
\*
\* Each constant is one fix; a config that turns one off is the code before it.
\*   Finalize  every container command ends in settle; lost -> destroy.
\*   Chain     a push checks the lock and lands inside one chain that
\*             #take also waits on (object.ts #serial).
\*   Abort     settle stops a late pull and awaits it before release.
\*   Expire    exec_deadline settles a killed command whose stream never ends.
EXTENDS Naturals
CONSTANTS Finalize, Chain, Abort, Expire
VARIABLES lock, tool, box, proc, stale, lost, push, pull, stuck, under
vars == <<lock, tool, box, proc, stale, lost, push, pull, stuck, under>>

\* lock:  fold.ts Ready.lock tag (free, exec, commit).
\* tool:  the container tool call: idle, taken (exec_started logged), running
\*        (copy pushed, process spawned), ended (event stream closed), failed
\*        (exec threw), settling (settle's pull in flight), cut (DO restarted
\*        under it), orphan (the deadline job settled it; the call is still
\*        stuck in its stream and holds nothing).
\* box:   the container holds changes not yet in the Workspace (dirty).
\* proc:  a process the container tool started is still live.
\* stale: the Workspace holds a write newer than container changes on their way.
\* lost:  harm. A pull applied container changes over that newer write.
\* push:  a preview or serve push passed its check and has not landed.
\* pull:  settle's pull is in flight, carrying clean or dirty changes.
\* stuck: the settle in flight is the deadline job's, for a stalled tool call.
\* under: harm. A push landed in the container under a live command.

Init == /\ lock = "free"
        /\ tool = "idle"
        /\ box = "clean"
        /\ proc = "none"
        /\ stale = FALSE
        /\ lost = FALSE
        /\ push = "none"
        /\ pull = "none"
        /\ stuck = FALSE
        /\ under = FALSE

\* fold.ts decide(write): go only while the lock is free. workspace.ts and
\* shellTool call it as `writable()` before each write.
Write == /\ lock = "free"
         /\ stale' = (box = "dirty" \/ pull = "dirty")
         /\ UNCHANGED <<lock, tool, box, proc, lost, push, pull, stuck, under>>

\* exec.ts containerTool: host.take -> object.ts #take -> decide(exec)
\* -> exec_started. With Chain, #take runs in the push chain, so it waits for
\* a push that passed its check.
Take == /\ tool = "idle"
        /\ lock = "free"
        /\ Chain => push = "none"
        /\ lock' = "exec"
        /\ tool' = "taken"
        /\ UNCHANGED <<box, proc, stale, lost, push, pull, stuck, under>>

\* workspace.runtime.exec: #pushForExec, then spawn (dist/index.js:8727).
Spawn == /\ tool = "taken"
         /\ tool' = "running"
         /\ proc' = "live"
         /\ stale' = FALSE
         /\ UNCHANGED <<lock, box, lost, push, pull, stuck, under>>

\* The command writes files in the container.
Change == /\ proc = "live"
          /\ box' = "dirty"
          /\ UNCHANGED <<lock, tool, proc, stale, lost, push, pull, stuck, under>>

\* The process exits or is killed; withPostPull runs one pull before the
\* stream closes (dist/index.js:7584). The pull may fail and stay pending.
Exit == /\ tool = "running"
        /\ tool' = "ended"
        /\ proc' = "none"
        /\ \/ /\ lost' = (lost \/ (box = "dirty" /\ stale))
              /\ box' = "clean"
           \/ UNCHANGED <<box, lost>>
        /\ UNCHANGED <<lock, stale, push, pull, stuck, under>>

\* workspace.runtime.exec or the stream throws (push, spawn or transport).
Fail == /\ tool \in {"taken", "running"}
        /\ tool' = "failed"
        /\ UNCHANGED <<lock, box, proc, stale, lost, push, pull, stuck, under>>

\* exec.ts settle, started by the finalizer: killExec, then one pull, which
\* fetches what the container holds now (A5). Before Finalize the tool
\* settled only after a throw.
Settle == /\ tool \in {"ended", "failed"}
          /\ Finalize \/ tool = "failed"
          /\ proc' = "none"
          /\ pull' = box
          /\ tool' = "settling"
          /\ UNCHANGED <<lock, box, stale, lost, push, stuck, under>>

\* settle's pull lands what it fetched (A1).
Land == /\ pull # "none"
        /\ lost' = (lost \/ (pull = "dirty" /\ stale))
        /\ box' = "clean"
        /\ pull' = "none"
        /\ UNCHANGED <<lock, tool, proc, stale, push, stuck, under>>

\* settle's pull fails; its changes stay pending in the container (A1).
Drop == /\ pull # "none"
        /\ pull' = "none"
        /\ UNCHANGED <<lock, tool, box, proc, stale, lost, push, stuck, under>>

\* The holder of the settle logs exec_ended: the tool through host.release,
\* or the deadline job, after which the stuck tool call is an orphan.
Ended == /\ lock' = "free"
         /\ tool' = IF stuck THEN "orphan" ELSE "idle"
         /\ stuck' = FALSE

\* settle came back "pulled": exec_ended{pulled}.
Release == /\ tool = "settling"
           /\ pull = "none"
           /\ box = "clean"
           /\ Ended
           /\ UNCHANGED <<box, proc, stale, lost, push, pull, under>>

\* settle came back "lost": the pull failed or ran past SETTLE. With
\* Finalize the container is destroyed (A3); with Abort the late pull is
\* stopped and awaited first, so nothing lands after exec_ended.
Lose == /\ tool = "settling"
        /\ Abort => pull = "none"
        /\ box' = IF Finalize THEN "clean" ELSE box
        /\ Ended
        /\ UNCHANGED <<proc, stale, lost, push, pull, under>>

\* The tool, before Finalize: exec_ended right after the stream.
Hasty == /\ tool = "ended"
         /\ ~Finalize
         /\ lock' = "free"
         /\ tool' = "idle"
         /\ UNCHANGED <<box, proc, stale, lost, push, pull, stuck, under>>

\* exec_deadline past DEADLINE while the tool runs: killExec.
Kill == /\ tool = "running"
        /\ proc = "live"
        /\ proc' = "none"
        /\ UNCHANGED <<lock, tool, box, stale, lost, push, pull, stuck, under>>

\* exec_deadline a grace period after the kill, the stream still open: the
\* job takes the settle from the stuck tool call.
Expired == /\ Expire
           /\ tool = "running"
           /\ proc = "none"
           /\ pull' = box
           /\ tool' = "settling"
           /\ stuck' = TRUE
           /\ UNCHANGED <<lock, box, proc, stale, lost, push, under>>

\* The stuck stream finally ends; finalize sees the job took the settle and
\* returns without touching the container.
Orphaned == /\ tool = "orphan"
            /\ tool' = "idle"
            /\ UNCHANGED <<lock, box, proc, stale, lost, push, pull, stuck, under>>

\* The DO restarts. The lock is in the log; the tool call and any pull or
\* push in flight are gone, and the container process may still run.
Restart == /\ tool \in {"taken", "running", "ended", "failed", "settling", "orphan"}
           /\ tool' = IF lock = "exec" THEN "cut" ELSE "idle"
           /\ pull' = "none"
           /\ push' = "none"
           /\ stuck' = FALSE
           /\ UNCHANGED <<lock, box, proc, stale, lost, under>>

\* object.ts #step exec_deadline with no tool running: settle, which with
\* Finalize destroys the container on lost, then reconcile -> exec_ended.
Reconcile == /\ tool = "cut"
             /\ lock = "exec"
             /\ proc' = "none"
             /\ pull' = box
             /\ tool' = "settling"
             /\ UNCHANGED <<lock, box, stale, lost, push, stuck, under>>

\* exec.ts serveTool and object.ts #preview: decide(serve | preview) goes
\* unless a container command holds the lock.
Check == /\ push = "none"
         /\ lock # "exec"
         /\ push' = "checked"
         /\ UNCHANGED <<lock, tool, box, proc, stale, lost, pull, stuck, under>>

\* ...then Workspace.push lands (A2, A5).
Push == /\ push = "checked"
        /\ under' = (under \/ proc = "live")
        /\ stale' = FALSE
        /\ push' = "none"
        /\ UNCHANGED <<lock, tool, box, proc, lost, pull, stuck>>

\* fold.ts ship_started (refused while a turn, so the tool, is busy) and
\* ship_committed / ship_failed.
Ship == /\ tool = "idle"
        /\ lock = "free"
        /\ lock' = "commit"
        /\ UNCHANGED <<tool, box, proc, stale, lost, push, pull, stuck, under>>

Committed == /\ lock = "commit"
             /\ lock' = "free"
             /\ UNCHANGED <<tool, box, proc, stale, lost, push, pull, stuck, under>>

Next == \/ Write \/ Take \/ Spawn \/ Change \/ Exit \/ Fail \/ Settle
        \/ Land \/ Drop \/ Release \/ Lose \/ Hasty \/ Kill \/ Expired
        \/ Orphaned \/ Restart \/ Reconcile \/ Check \/ Push \/ Ship
        \/ Committed

\* Harm: a file edit is overwritten by an older container copy.
NoLostWrite == ~lost

\* Harm: the container's copy changes under a running command.
NoPushUnder == ~under

\* fold.ts exec_started / exec_ended: the tool holds the lock from take to release.
Held == tool \in {"taken", "running", "ended", "failed", "settling", "cut"} => lock = "exec"
====
