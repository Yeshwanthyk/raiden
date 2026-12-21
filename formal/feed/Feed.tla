---- MODULE Feed ----
EXTENDS Naturals
CONSTANTS Skip, Recheck, Fence, Terminal, Persist, Expire, Clear
\* kind separates watch cards from non-watch cards (task, check, reminder).
VARIABLES ui, status, source, observed, checkpoint, run, failures, paused,
          version, cardSource, draft, snooze, wake, expired, pending, pendingVersion,
          persisted, sends, recheckSource, badInfer, badRecheck, badFresh,
          badTerminal, lateEffect, kind, inboxBriefs
vars == <<ui, status, source, observed, checkpoint, run, failures, paused,
          version, cardSource, draft, snooze, wake, expired, pending, pendingVersion,
          persisted, sends, recheckSource, badInfer, badRecheck, badFresh,
          badTerminal, lateEffect, kind, inboxBriefs>>

Init == /\ ui = "watching"
        /\ status = "none"
        /\ source = 1
        /\ observed = 1
        /\ checkpoint = 0
        /\ run = "idle"
        /\ failures = 0
        /\ paused = FALSE
        /\ version = 0
        /\ cardSource = 0
        /\ draft = 0
        /\ snooze = FALSE
        /\ wake = FALSE
        /\ expired = FALSE
        /\ pending = "none"
        /\ pendingVersion = 0
        /\ persisted = FALSE
        /\ sends = 0
        /\ recheckSource = 0
        /\ badInfer = FALSE
        /\ badRecheck = FALSE
        /\ badFresh = FALSE
        /\ badTerminal = FALSE
        /\ lateEffect = FALSE
        /\ kind = "watch"
        /\ inboxBriefs = 0

\* External MCP source content changes between the two fingerprints.
SourceChange == /\ kind = "watch" /\ ui /= "gone"
                /\ source' = 3 - source
                /\ UNCHANGED <<kind, inboxBriefs, ui, status, observed, checkpoint, run, failures, paused,
                               version, cardSource, draft, snooze, wake, pending,
                               pendingVersion, persisted, sends, recheckSource, badInfer,
                               badRecheck, badFresh, badTerminal, lateEffect, expired>>

Refreshable == status = "stale" \/ (status = "open" /\ expired)

\* Time passes beyond the card's seven-day approval window.
Age == /\ kind = "watch" /\ status /= "none" /\ ~expired
       /\ expired' = TRUE
       /\ UNCHANGED <<kind, inboxBriefs, ui, status, source, observed, checkpoint, run, failures, paused,
                      version, cardSource, draft, snooze, wake, pending, pendingVersion,
                      persisted, sends, recheckSource, badInfer, badRecheck, badFresh,
                      badTerminal, lateEffect>>

\* Watch run lifecycle: scheduled claim or manual run, observe, infer, commit, fail.
StartScheduled == /\ kind = "watch" /\ run = "idle" /\ ~paused
                  /\ ui \in {"watching", "open", "snoozed", "done", "stale"}
                  /\ pending = "none"
                  /\ run' = "reading"
                  /\ UNCHANGED <<kind, inboxBriefs, ui, status, source, observed, checkpoint, failures, paused,
                                 version, cardSource, draft, snooze, wake, expired, pending,
                                 pendingVersion, persisted, sends, recheckSource, badInfer,
                                 badRecheck, badFresh, badTerminal, lateEffect>>

StartManual == /\ kind = "watch" /\ run = "idle" /\ ~paused
               /\ ui \in {"watching", "open", "snoozed", "done", "stale"}
               /\ pending = "none"
               /\ run' = "manualReading"
               /\ UNCHANGED <<kind, inboxBriefs, ui, status, source, observed, checkpoint, failures, paused,
                              version, cardSource, draft, snooze, wake, expired, pending,
                              pendingVersion, persisted, sends, recheckSource, badInfer,
                              badRecheck, badFresh, badTerminal, lateEffect>>

Quiet == /\ kind = "watch" /\ run \in {"reading", "manualReading"} /\ Skip /\ checkpoint = source
         /\ (run = "reading" \/ ~Refreshable)
         /\ observed' = source
         /\ run' = "idle"
         /\ failures' = 0
         /\ UNCHANGED <<kind, inboxBriefs, ui, status, source, checkpoint, paused, version, cardSource,
                        draft, snooze, wake, expired, pending, pendingVersion, persisted,
                        sends, recheckSource, badInfer, badRecheck, badFresh, badTerminal,
                        lateEffect>>

Infer == /\ kind = "watch" /\ run \in {"reading", "manualReading"}
         /\ (checkpoint /= source \/ (run = "manualReading" /\ Refreshable) \/ ~Skip)
         /\ observed' = source
         /\ run' = "thinking"
         /\ badInfer' = (badInfer \/ ((run = "reading" /\ checkpoint = source)
                                       \/ (run = "manualReading" /\ checkpoint = source /\ ~Refreshable)))
         /\ UNCHANGED <<kind, inboxBriefs, ui, status, source, checkpoint, failures, paused, version,
                        cardSource, draft, snooze, wake, expired, pending, pendingVersion,
                        persisted, sends, recheckSource, badRecheck, badFresh,
                        badTerminal, lateEffect>>

\* Posted answer inserts a fresh card; any prior open card is retired and its snooze kept.
Post == /\ kind = "watch" /\ run = "thinking"
        /\ checkpoint' = observed
        /\ cardSource' = observed
        /\ status' = "open"
        /\ snooze' = (status = "open" /\ snooze)
        /\ ui' = (IF (status = "open" /\ snooze) THEN "snoozed" ELSE "open")
        /\ wake' = (IF Clear THEN (status = "open" /\ snooze)
                             ELSE (wake \/ (status = "open" /\ snooze)))
        /\ version' = 1
        /\ draft' = 0
        /\ sends' = 0
        /\ kind' \in {"watch", "task", "check", "reminder"}
        /\ run' = "idle"
        /\ failures' = 0
        /\ expired' = FALSE
        /\ pending' = "none"
        /\ pendingVersion' = 0
        /\ persisted' = FALSE
        /\ UNCHANGED <<source, observed, paused, recheckSource, badInfer, badRecheck,
                       badFresh, badTerminal, lateEffect, inboxBriefs>>

\* Quiet answer retires open or done cards; other card states are left alone.
Retire == /\ (kind /= "watch" \/ run = "thinking")
          /\ ((status /= "open" /\ status /= "done") \/ version < 6)
          /\ checkpoint' = observed
          /\ status' = (IF status = "open" \/ status = "done" THEN "stale" ELSE status)
          /\ ui' = (IF status = "open" \/ status = "done" THEN "stale" ELSE ui)
          /\ version' = (IF status = "open" \/ status = "done" THEN version + 1 ELSE version)
          /\ wake' = (IF status = "open" \/ status = "done" THEN (IF Clear THEN FALSE ELSE wake) ELSE wake)
          /\ run' = "idle"
          /\ failures' = 0
          /\ UNCHANGED <<kind, inboxBriefs, source, observed, paused, cardSource, draft, snooze, pending,
                         pendingVersion, persisted, sends, recheckSource, badInfer,
                         badRecheck, badFresh, badTerminal, lateEffect, expired>>

Fail == /\ kind = "watch" /\ run \in {"reading", "manualReading", "thinking"} /\ failures < 3
        /\ (failures + 1 < 3 \/ (status /= "open" /\ status /= "done") \/ version < 6)
        /\ run' = "idle"
        /\ failures' = failures + 1
        /\ paused' = (failures + 1 >= 3)
        /\ checkpoint' = (IF failures + 1 >= 3 THEN 0 ELSE checkpoint)
        /\ status' = (IF failures + 1 >= 3 /\ (status = "open" \/ status = "done") THEN "stale" ELSE status)
        /\ ui' = (IF failures + 1 >= 3 /\ (status = "open" \/ status = "done") THEN "stale" ELSE ui)
        /\ version' = (IF failures + 1 >= 3 /\ (status = "open" \/ status = "done") THEN version + 1 ELSE version)
        /\ wake' = (IF failures + 1 >= 3 /\ (status = "open" \/ status = "done") THEN (IF Clear THEN FALSE ELSE wake) ELSE wake)
        /\ UNCHANGED <<kind, inboxBriefs, source, observed, cardSource, draft, snooze, pending, pendingVersion,
                       persisted, sends, recheckSource, badInfer, badRecheck, badFresh,
                       badTerminal, lateEffect, expired>>

Timeout == /\ kind = "watch" /\ run \in {"reading", "manualReading", "thinking"} /\ failures < 3
           /\ (failures + 1 < 3 \/ (status /= "open" /\ status /= "done") \/ version < 6)
           /\ run' = "expired"
           /\ failures' = failures + 1
           /\ paused' = (failures + 1 >= 3)
           /\ checkpoint' = (IF failures + 1 >= 3 THEN 0 ELSE checkpoint)
           /\ status' = (IF failures + 1 >= 3 /\ (status = "open" \/ status = "done") THEN "stale" ELSE status)
           /\ ui' = (IF failures + 1 >= 3 /\ (status = "open" \/ status = "done") THEN "stale" ELSE ui)
           /\ version' = (IF failures + 1 >= 3 /\ (status = "open" \/ status = "done") THEN version + 1 ELSE version)
           /\ wake' = (IF failures + 1 >= 3 /\ (status = "open" \/ status = "done") THEN (IF Clear THEN FALSE ELSE wake) ELSE wake)
           /\ UNCHANGED <<kind, inboxBriefs, source, observed, cardSource, draft, snooze, pending, pendingVersion,
                          persisted, sends, recheckSource, badInfer, badRecheck, badFresh,
                          badTerminal, lateEffect, expired>>

Late == /\ kind = "watch" /\ run = "expired"
        /\ run' = "idle"
        /\ lateEffect' = (lateEffect \/ ~Expire)
        /\ UNCHANGED <<kind, inboxBriefs, ui, status, source, observed, checkpoint, failures, paused, version,
                       cardSource, draft, snooze, wake, pending, pendingVersion, persisted,
                       sends, recheckSource, badInfer, badRecheck, badFresh, badTerminal, expired>>

\* Card reviews. Fence=false accepts edits with a stale version token.
StaleEdit == /\ kind = "watch" /\ ~Fence /\ ui \in {"open", "snoozed"} /\ pending = "none"
               /\ version > 0 /\ version < 6
               /\ version' = version + 1
               /\ draft' = 1 - draft
               /\ badFresh' = TRUE
               /\ UNCHANGED <<kind, inboxBriefs, ui, status, source, observed, checkpoint, run, failures,
                              paused, cardSource, snooze, wake, pending, pendingVersion,
                              persisted, sends, recheckSource, badInfer, badRecheck,
                              badTerminal, lateEffect, expired>>

SaveEdit == /\ kind = "watch" /\ ui \in {"open", "snoozed", "checking"} /\ version > 0 /\ version < 6
             /\ version' = version + 1
             /\ draft' = 1 - draft
             /\ ui' = (IF snooze THEN "snoozed" ELSE "open")
             /\ UNCHANGED <<kind, inboxBriefs, status, source, observed, checkpoint, run, failures, paused,
                            cardSource, snooze, wake, pending, pendingVersion, persisted,
                            sends, recheckSource, badInfer, badRecheck, badFresh,
                            badTerminal, lateEffect, expired>>

Snooze == /\ ui \in {"open", "snoozed", "checking"} /\ version > 0 /\ version < 6
          /\ version' = version + 1
          /\ snooze' = TRUE
          /\ wake' = TRUE
          /\ ui' = "snoozed"
          /\ UNCHANGED <<kind, inboxBriefs, status, source, observed, checkpoint, run, failures, paused,
                         cardSource, draft, pending, pendingVersion, persisted, sends,
                         recheckSource, badInfer, badRecheck, badFresh, badTerminal,
                         lateEffect, expired>>

\* Alarm wakes due snoozes; wake column clears while open card data keeps until.
Alarm == /\ snooze /\ (ui = "snoozed" \/ ui = "checking")
         /\ snooze' = FALSE
         /\ wake' = FALSE
         /\ ui' = (IF ui = "checking" THEN "checking" ELSE "open")
         /\ UNCHANGED <<kind, inboxBriefs, status, source, observed, checkpoint, run, failures, paused,
                        version, cardSource, draft, pending, pendingVersion, persisted,
                        sends, recheckSource, badInfer, badRecheck, badFresh, badTerminal,
                        lateEffect, expired>>

DoneCard == /\ ui \in {"open", "snoozed", "checking"} /\ version > 0 /\ version < 6
            /\ version' = version + 1
            /\ status' = "done"
            /\ ui' = "done"
            /\ wake' = (IF Clear THEN FALSE ELSE wake)
            /\ UNCHANGED <<kind, inboxBriefs, source, observed, checkpoint, run, failures, paused, cardSource,
                           draft, snooze, pending, pendingVersion, persisted, sends,
                           recheckSource, badInfer, badRecheck, badFresh, badTerminal,
                           lateEffect, expired>>

Restore == /\ ui \in {"open", "snoozed", "checking", "done"} /\ version > 0 /\ version < 6
           /\ version' = version + 1
           /\ status' = "open"
           /\ ui' = "open"
           /\ snooze' = FALSE
           /\ wake' = (IF Clear THEN FALSE ELSE wake)
           /\ UNCHANGED <<kind, inboxBriefs, source, observed, checkpoint, run, failures, paused, cardSource,
                          draft, pending, pendingVersion, persisted, sends, recheckSource,
                          badInfer, badRecheck, badFresh, badTerminal, lateEffect, expired>>

\* Terminal=false reopens applied/unknown cards, allowing a second dispatch.
RestoreTerminal == /\ ~Terminal /\ kind = "watch" /\ ui \in {"applied", "unknown"} /\ version < 6
                   /\ badTerminal' = TRUE
                   /\ version' = version + 1
                   /\ status' = "open"
                   /\ ui' = "open"
                   /\ snooze' = FALSE
                   /\ wake' = FALSE
                   /\ pending' = "none"
                   /\ pendingVersion' = 0
                   /\ persisted' = FALSE
                   /\ UNCHANGED <<kind, inboxBriefs, source, observed, checkpoint, run, failures, paused,
                                  cardSource, draft, sends, recheckSource, badInfer,
                                  badRecheck, badFresh, lateEffect, expired>>

ApplyStart == /\ kind = "watch" /\ ui = "open" /\ pending = "none" /\ run = "idle"
              /\ ~paused /\ ~snooze /\ ~expired /\ version > 0 /\ version < 6
              /\ ui' = "checking"
              /\ pending' = "recheck"
              /\ pendingVersion' = version
              /\ UNCHANGED <<kind, inboxBriefs, status, source, observed, checkpoint, run, failures, paused,
                             version, cardSource, draft, snooze, wake, persisted, sends,
                             recheckSource, badInfer, badRecheck, badFresh, badTerminal,
                             lateEffect, expired>>

\* The apply request resumes from its recheck await.
RejectRecheck == /\ kind = "watch" /\ pending = "recheck"
                /\ pending' = "none"
                /\ pendingVersion' = 0
                /\ ui' = (IF ui = "checking" THEN (IF snooze THEN "snoozed" ELSE "open") ELSE ui)
                /\ UNCHANGED <<kind, inboxBriefs, status, source, observed, checkpoint, run, failures, paused,
                               version, cardSource, draft, snooze, wake, persisted, sends,
                               recheckSource, badInfer, badRecheck, badFresh, badTerminal,
                               lateEffect, expired>>

StaleApply == /\ kind = "watch" /\ pending = "recheck" /\ ui = "checking" /\ status = "open"
             /\ version = pendingVersion /\ version < 6 /\ Recheck /\ source /= cardSource
          /\ ~paused
             /\ pending' = "none"
             /\ pendingVersion' = 0
             /\ ui' = "stale"
             /\ status' = "stale"
             /\ version' = version + 1
             /\ wake' = (IF Clear THEN FALSE ELSE wake)
             /\ UNCHANGED <<kind, inboxBriefs, source, observed, checkpoint, run, failures, paused, cardSource,
                            draft, snooze, persisted, sends, recheckSource, badInfer,
                            badRecheck, badFresh, badTerminal, lateEffect, expired>>

Attempt == /\ kind = "watch" /\ pending = "recheck" /\ ui = "checking" /\ status = "open"
          /\ version = pendingVersion /\ version < 6
          /\ ~expired /\ ~paused
          /\ (~Recheck \/ source = cardSource)
          /\ recheckSource' = source
          /\ persisted' = Persist
          /\ pending' = "sync"
          /\ ui' = "sending"
          /\ status' = (IF Persist THEN "unknown" ELSE "open")
          /\ version' = (IF Persist THEN version + 1 ELSE version)
          /\ wake' = (IF Persist THEN (IF Clear THEN FALSE ELSE wake) ELSE wake)
          /\ UNCHANGED <<kind, inboxBriefs, source, observed, checkpoint, run, failures, paused, cardSource,
                         draft, snooze, pendingVersion, sends, badInfer, badRecheck,
                         badFresh, badTerminal, lateEffect, expired>>

ApplyAbort == /\ kind = "watch" /\ pending = "recheck"
             /\ (status /= "open" \/ version /= pendingVersion \/ expired \/ paused)
             /\ pending' = "none"
             /\ pendingVersion' = 0
             /\ ui' = (IF ui = "checking" THEN (IF snooze THEN "snoozed" ELSE "open") ELSE ui)
             /\ UNCHANGED <<kind, inboxBriefs, status, source, observed, checkpoint, run, failures, paused,
                            version, cardSource, draft, snooze, wake, persisted, sends,
                            recheckSource, badInfer, badRecheck, badFresh, badTerminal,
                            lateEffect, expired>>

\* Access or expiry changed while syncing attempted state: stale, nothing sent.
AbortStale == /\ kind = "watch" /\ pending = "sync" /\ (expired \/ paused) /\ version < 6
              /\ pending' = "none"
              /\ pendingVersion' = 0
              /\ persisted' = FALSE
              /\ status' = "stale"
              /\ ui' = "stale"
              /\ version' = version + 1
              /\ wake' = (IF Clear THEN FALSE ELSE wake)
              /\ UNCHANGED <<kind, inboxBriefs, source, observed, checkpoint, run, failures, paused, cardSource,
                             draft, snooze, sends, recheckSource, badInfer, badRecheck,
                             badFresh, badTerminal, lateEffect, expired>>

Dispatch == /\ kind = "watch" /\ pending = "sync"
            /\ ~expired /\ ~paused
            /\ version = pendingVersion + (IF persisted THEN 1 ELSE 0)
            /\ sends < 2
            /\ sends' = sends + 1
            /\ pending' = "invoke"
            /\ badRecheck' = (badRecheck \/ (recheckSource /= cardSource))
            /\ UNCHANGED <<kind, inboxBriefs, ui, status, source, observed, checkpoint, run, failures, paused,
                           version, cardSource, draft, snooze, wake, pendingVersion,
                           persisted, recheckSource, badInfer, badFresh, badTerminal,
                           lateEffect, expired>>

RestartCheck == /\ kind = "watch" /\ ui = "checking" /\ pending = "recheck"
               /\ ui' = (IF snooze THEN "snoozed" ELSE "open")
               /\ pending' = "none"
               /\ pendingVersion' = 0
               /\ UNCHANGED <<kind, inboxBriefs, status, source, observed, checkpoint, run, failures, paused,
                              version, cardSource, draft, snooze, wake, persisted, sends,
                              recheckSource, badInfer, badRecheck, badFresh, badTerminal,
                              lateEffect, expired>>

RestartSend == /\ kind = "watch" /\ ui = "sending" /\ pending \in {"sync", "invoke"}
              /\ ui' = (IF persisted THEN "unknown" ELSE (IF snooze THEN "snoozed" ELSE "open"))
              /\ status' = (IF persisted THEN "unknown" ELSE "open")
              /\ pending' = "none"
              /\ pendingVersion' = 0
              /\ persisted' = FALSE
              /\ UNCHANGED <<kind, inboxBriefs, source, observed, checkpoint, run, failures, paused, version,
                             cardSource, draft, snooze, wake, sends, recheckSource, badInfer,
                             badRecheck, badFresh, badTerminal, lateEffect, expired>>

Applied == /\ kind = "watch" /\ pending = "invoke"
           /\ version = pendingVersion + (IF persisted THEN 1 ELSE 0) /\ version < 6
           /\ pending' = "none"
           /\ pendingVersion' = 0
           /\ persisted' = FALSE
           /\ status' = "applied"
           /\ ui' = "applied"
           /\ version' = version + 1
           /\ wake' = (IF Clear THEN FALSE ELSE wake)
           /\ UNCHANGED <<kind, inboxBriefs, source, observed, checkpoint, run, failures, paused, cardSource,
                          draft, snooze, sends, recheckSource, badInfer, badRecheck,
                          badFresh, badTerminal, lateEffect, expired>>

Unconfirmed == /\ kind = "watch" /\ pending = "invoke"
               /\ version = pendingVersion + (IF persisted THEN 1 ELSE 0) /\ version < 6
               /\ pending' = "none"
               /\ pendingVersion' = 0
               /\ persisted' = FALSE
               /\ status' = "unknown"
               /\ ui' = "unknown"
               /\ version' = version + 1
               /\ wake' = (IF Clear THEN FALSE ELSE wake)
               /\ UNCHANGED <<kind, inboxBriefs, source, observed, checkpoint, run, failures, paused, cardSource,
                              draft, snooze, sends, recheckSource, badInfer, badRecheck,
                              badFresh, badTerminal, lateEffect, expired>>

Pause == /\ ui /= "gone" /\ run = "idle" /\ ~paused
        /\ ((status /= "open" /\ status /= "done") \/ version < 6)
        /\ paused' = TRUE
        /\ checkpoint' = 0
        /\ status' = (IF status = "open" \/ status = "done" THEN "stale" ELSE status)
        /\ ui' = (IF (status = "open" \/ status = "done") /\ ui /= "gone" THEN "stale" ELSE ui)
        /\ version' = (IF status = "open" \/ status = "done" THEN version + 1 ELSE version)
        /\ wake' = (IF status = "open" \/ status = "done" THEN (IF Clear THEN FALSE ELSE wake) ELSE wake)
        /\ UNCHANGED <<kind, inboxBriefs, source, observed, run, failures, cardSource, draft, snooze, expired,
                       pending, pendingVersion, persisted, sends, recheckSource, badInfer,
                       badRecheck, badFresh, badTerminal, lateEffect>>

Delete == /\ ui /= "gone" /\ pending = "none" /\ run = "idle"
          /\ ui' = "gone"
          /\ status' = "none"
          /\ checkpoint' = 0
          /\ failures' = 0
          /\ paused' = FALSE
          /\ version' = 0
          /\ cardSource' = 0
          /\ draft' = 0
          /\ snooze' = FALSE
          /\ wake' = FALSE
          /\ expired' = FALSE
          /\ sends' = 0
          /\ recheckSource' = 0
          /\ UNCHANGED <<kind, inboxBriefs, source, observed, run, pending, pendingVersion, persisted,
                         badInfer, badRecheck, badFresh, badTerminal, lateEffect>>

Done == /\ ui = "gone" /\ UNCHANGED vars

Next == SourceChange \/ Age \/ StartScheduled \/ StartManual \/ Quiet \/ Infer \/ Post
        \/ Retire \/ Fail \/ Timeout \/ Late \/ StaleEdit \/ SaveEdit \/ Snooze
        \/ Alarm \/ DoneCard \/ Restore \/ RestoreTerminal \/ ApplyStart
        \/ RejectRecheck \/ StaleApply \/ Attempt \/ ApplyAbort \/ AbortStale
        \/ Dispatch \/ RestartCheck \/ RestartSend \/ Applied \/ Unconfirmed
        \/ Pause \/ Delete \/ Done

NoInference == ~badInfer
Rechecked == ~badRecheck
Fresh == ~badFresh
OneDispatch == sends <= 1
TerminalReceipt == ~badTerminal /\
                   ((ui = "applied") => (sends = 1)) /\
                   ((ui \in {"applied", "unknown"}) => (pending = "none"))
NoLateEffect == ~lateEffect
WakeArmed == wake = (status = "open" /\ snooze)
NoInboxAutomation == inboxBriefs = 0
WatchOnlyActionAuthority == kind = "watch" \/
  (pending = "none" /\ sends = 0
   /\ status \in {"none", "open", "done", "stale"}
   /\ ui \in {"watching", "open", "snoozed", "done", "stale", "gone"})
NonWatchLifecycle == kind = "watch" \/
  (status \in {"none", "open", "done", "stale"}
   /\ ui \in {"watching", "open", "snoozed", "done", "stale", "gone"}
   /\ pending = "none" /\ sends = 0)
====
