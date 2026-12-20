---- MODULE Evidence ----
\* Decision evidence in src/home/follow-ups.ts.
\*
\* One event-only rule follows a source with three observed snapshot versions
\* (0..2). Two accepted inputs arrive in order: 1=A then 2=B. A is claimed and
\* evaluated at one version; B can arrive before the first evaluation
\* (coalesced), during the first evaluation, or while A's lost acknowledgement
\* is retried. `through` is follow_state.through_seq; `op` is the persisted
\* follow_state.operation; `frozen*` is the row in follow_decisions written
\* before await host.follow. Session's durable request-key receipt is
\* `admitted`. `firstVersion` and `firstFrontier` are audit bookkeeping for the
\* evidence frozen on an operation's first dispatch. `committedVersions` records
\* the observed versions of dispatched decisions.
\*
\* `version` is the snapshot observed by host.feed.observe and `baseline` is
\* automations.checkpoint. conditionOf (source-condition.ts) compares them for
\* the "changed" condition: equal means quiet, different means deliver.
\*
\* Each constant removes one guard:
\*   FreezeVersion  persist the observed version and settle retries against it.
\*   FreezeInputs   persist the claimed input frontier and settle only inside it.
EXTENDS Naturals
CONSTANTS FreezeVersion, FreezeInputs

Ids == 1..2                 \* 1 = event A, 2 = event B
Ops == 1..2
Versions == 0..2
Sentinel == 3               \* "not set" for Ops-indexed audit maps

VARIABLES version, baseline, inputState, evidence, handledBy, phase,
          op, nextOp, through, frozenOp, frozenVersion, frozenThrough,
          attemptVersion, firstVersion, firstFrontier, admitted,
          committedVersions
vars == <<version, baseline, inputState, evidence, handledBy, phase,
          op, nextOp, through, frozenOp, frozenVersion, frozenThrough,
          attemptVersion, firstVersion, firstFrontier, admitted,
          committedVersions>>

Pending == {i \in Ids : inputState[i] = "pending"}
Frontier == IF inputState[2] # "absent" THEN 2
            ELSE IF inputState[1] # "absent" THEN 1
            ELSE 0

Init ==
    /\ version = 0
    /\ baseline = 0
    /\ inputState = [i \in Ids |-> "absent"]
    /\ evidence = [i \in Ids |-> 0]
    /\ handledBy = [i \in Ids |-> 0]
    /\ phase = "idle"
    /\ op = 0 /\ nextOp = 1 /\ through = 0
    /\ frozenOp = 0 /\ frozenVersion = 0 /\ frozenThrough = 0
    /\ attemptVersion = Sentinel
    /\ firstVersion = [k \in Ops |-> Sentinel]
    /\ firstFrontier = [k \in Ops |-> Sentinel]
    /\ admitted = {}
    /\ committedVersions = {0}

\* Source snapshot changes; includes 0 -> 1 -> 2 and return 0 -> 1 -> 0.
Change(v) ==
    /\ v \in Versions /\ v /= version
    /\ version' = v
    /\ UNCHANGED <<baseline, inputState, evidence, handledBy, phase, op,
                  nextOp, through, frozenOp, frozenVersion, frozenThrough,
                  attemptVersion, firstVersion, firstFrontier, admitted,
                  committedVersions>>

\* signal() enqueues a matching event in follow_events.
AcceptA ==
    /\ inputState[1] = "absent"
    /\ inputState' = [inputState EXCEPT ![1] = "pending"]
    /\ UNCHANGED <<version, baseline, evidence, handledBy, phase, op, nextOp,
                  through, frozenOp, frozenVersion, frozenThrough,
                  attemptVersion, firstVersion, firstFrontier, admitted,
                  committedVersions>>

AcceptB ==
    /\ inputState[2] = "absent"
    /\ inputState[1] # "absent"
    /\ inputState' = [inputState EXCEPT ![2] = "pending"]
    /\ UNCHANGED <<version, baseline, evidence, handledBy, phase, op, nextOp,
                  through, frozenOp, frozenVersion, frozenThrough,
                  attemptVersion, firstVersion, firstFrontier, admitted,
                  committedVersions>>

\* claim(): allocate an operation once; retries keep follow_state.operation.
Claim ==
    /\ phase = "idle"
    /\ Pending /= {}
    /\ (op /= 0 \/ nextOp <= 2)
    /\ phase' = "eval"
    /\ op' = IF op = 0 THEN nextOp ELSE op
    /\ nextOp' = IF op = 0 THEN nextOp + 1 ELSE nextOp
    /\ UNCHANGED <<version, baseline, inputState, evidence, handledBy,
                  through, frozenOp, frozenVersion, frozenThrough,
                  attemptVersion, firstVersion, firstFrontier, admitted,
                  committedVersions>>

\* execute() marks claimed inputs with the completion outcome and evidence.
DispositionOf(s, frontier, d) ==
    [i \in Ids |->
       IF inputState[i] = "pending" /\ i <= frontier THEN d ELSE s[i]]
EvidenceOf(ev, frontier, v) ==
    [i \in Ids |->
       IF inputState[i] = "pending" /\ i <= frontier THEN v ELSE ev[i]]
HandledBy(by, frontier, operation) ==
    [i \in Ids |->
       IF inputState[i] = "pending" /\ i <= frontier THEN operation ELSE by[i]]

\* Fresh execute(): through_seq is captured once; observed version is compared
\* with baseline as conditionOf does. Quiet settles in place. Deliver freezes
\* the decision before await host.follow and moves to the reply phase.
EvaluateFresh ==
    /\ phase = "eval"
    /\ frozenOp = 0
    /\ LET frontier == IF FreezeInputs
                       THEN (IF through = 0 THEN Frontier ELSE through)
                       ELSE Frontier IN
       IF version = baseline
       THEN /\ inputState' = DispositionOf(inputState, frontier, "quiet")
            /\ evidence' = EvidenceOf(evidence, frontier, version)
            /\ handledBy' = HandledBy(handledBy, frontier, op)
            /\ phase' = "idle"
            /\ op' = 0
            /\ through' = 0
            /\ frozenOp' = 0 /\ frozenVersion' = 0 /\ frozenThrough' = 0
            /\ attemptVersion' = Sentinel
            /\ baseline' = baseline
            /\ UNCHANGED <<version, nextOp, firstVersion, firstFrontier,
                          admitted, committedVersions>>
       ELSE /\ phase' = "reply"
            /\ through' = frontier
            /\ frozenOp' = IF FreezeVersion THEN op ELSE 0
            /\ frozenVersion' = IF FreezeVersion THEN version ELSE 0
            /\ frozenThrough' = IF FreezeVersion /\ FreezeInputs THEN frontier ELSE 0
            /\ attemptVersion' = version
            /\ firstVersion' = IF firstVersion[op] = Sentinel
                               THEN [firstVersion EXCEPT ![op] = version]
                               ELSE firstVersion
            /\ firstFrontier' = IF firstFrontier[op] = Sentinel
                                THEN [firstFrontier EXCEPT ![op] = frontier]
                                ELSE firstFrontier
            /\ UNCHANGED <<version, baseline, inputState, evidence,
                          handledBy, op, nextOp, admitted, committedVersions>>

\* Retry of a frozen decision: lookupFollow returns accepted. Settle against
\* the frozen version and frozen input frontier, never fresh observation.
Recover ==
    /\ phase = "eval"
    /\ frozenOp # 0
    /\ frozenOp = op
    /\ op \in admitted
    /\ LET frontier == IF FreezeInputs THEN frozenThrough ELSE Frontier
           v == frozenVersion
           committed == IF firstVersion[op] = Sentinel THEN v ELSE firstVersion[op] IN
       /\ inputState' = DispositionOf(inputState, frontier, "delivered")
       /\ evidence' = EvidenceOf(evidence, frontier, v)
       /\ handledBy' = HandledBy(handledBy, frontier, op)
       /\ baseline' = v
       /\ committedVersions' = committedVersions \cup {committed}
       /\ phase' = "idle" /\ op' = 0 /\ through' = 0
       /\ frozenOp' = 0 /\ frozenVersion' = 0 /\ frozenThrough' = 0
       /\ attemptVersion' = Sentinel
       /\ UNCHANGED <<version, nextOp, firstVersion, firstFrontier, admitted>>

\* Home lost the request before Session recorded the operation.
BeforeAdmission ==
    /\ phase = "reply"
    /\ frozenOp # 0
    /\ op \notin admitted
    /\ phase' = "idle"
    /\ UNCHANGED <<version, baseline, inputState, evidence, handledBy, op,
                  nextOp, through, frozenOp, frozenVersion, frozenThrough,
                  attemptVersion, firstVersion, firstFrontier, admitted, committedVersions>>

\* An authoritative absence releases only the decision. EvaluateFresh rechecks
\* the source using the same operation and original claimed input frontier.
ReplayAbsent ==
    /\ phase = "eval"
    /\ frozenOp # 0
    /\ frozenOp = op
    /\ op \notin admitted
    /\ firstVersion' = [firstVersion EXCEPT ![op] = Sentinel]
    /\ frozenOp' = 0 /\ frozenVersion' = 0 /\ frozenThrough' = 0
    /\ attemptVersion' = Sentinel
    /\ UNCHANGED <<phase, version, baseline, inputState, evidence, handledBy,
                  op, nextOp, through, firstFrontier, admitted, committedVersions>>

\* host.follow acknowledged: record receipt, settle the claimed frontier with
\* the decision's frozen/attempt observed version, and clear the attempt.
Accepted ==
    /\ phase = "reply"
    /\ op /= 0
    /\ LET frontier == IF frozenOp /= 0 /\ ~FreezeInputs THEN Frontier ELSE through
           v == IF frozenOp /= 0 THEN frozenVersion ELSE attemptVersion
           committed == IF firstVersion[op] = Sentinel THEN v ELSE firstVersion[op] IN
       /\ inputState' = DispositionOf(inputState, frontier, "delivered")
       /\ evidence' = EvidenceOf(evidence, frontier, v)
       /\ handledBy' = HandledBy(handledBy, frontier, op)
       /\ admitted' = admitted \cup {op}
       /\ baseline' = v
       /\ committedVersions' = committedVersions \cup {committed}
       /\ phase' = "idle" /\ op' = 0 /\ through' = 0
       /\ frozenOp' = 0 /\ frozenVersion' = 0 /\ frozenThrough' = 0
       /\ attemptVersion' = Sentinel
       /\ UNCHANGED <<version, nextOp, firstVersion, firstFrontier>>

\* host.follow accepted the operation but the reply was lost. complete(..., retry)
\* keeps follow_decisions, follow_events, through_seq, operation and checkpoint.
LostAck ==
    /\ phase = "reply"
    /\ op /= 0
    /\ admitted' = admitted \cup {op}
    /\ phase' = "idle"
    /\ UNCHANGED <<version, baseline, inputState, evidence, handledBy, op,
                  nextOp, through, frozenOp, frozenVersion, frozenThrough,
                  attemptVersion, firstVersion, firstFrontier, committedVersions>>

Next == (\E v \in Versions : Change(v)) \/ AcceptA \/ AcceptB \/ Claim
        \/ EvaluateFresh \/ Recover \/ BeforeAdmission \/ ReplayAbsent \/ Accepted \/ LostAck

Spec == Init /\ [][Next]_vars

\* Every accepted input is pending or has one explicit disposition; quiet
\* dispositions never cover an admitted operation and delivered ones always do.
ExplicitDisposition ==
    /\ \A i \in Ids :
         inputState[i] \in {"absent", "pending", "quiet", "delivered"}
    /\ \A i \in Ids :
         inputState[i] \in {"quiet", "delivered"} =>
           /\ evidence[i] \in Versions
           /\ handledBy[i] \in Ops
           /\ IF inputState[i] = "quiet"
              THEN handledBy[i] \notin admitted
              ELSE handledBy[i] \in admitted

\* A dispatched decision is settled at its first observed version; an
\* undispatched batch may be quiet. Baseline only moves to committed versions.
FrozenVersionAttribution ==
    /\ \A i \in Ids :
         inputState[i] \in {"quiet", "delivered"} =>
           IF firstVersion[handledBy[i]] = Sentinel
           THEN inputState[i] = "quiet"
           ELSE /\ inputState[i] = "delivered"
                /\ evidence[i] = firstVersion[handledBy[i]]
    /\ baseline \in committedVersions

\* No decision handles an input beyond the frontier frozen on its first
\* dispatch; retries and overlapping arrivals cannot advance claimed inputs.
NoBeyondFrozenInputs ==
    \A i \in Ids :
      inputState[i] \in {"quiet", "delivered"} =>
        IF firstFrontier[handledBy[i]] = Sentinel
        THEN TRUE
        ELSE i <= firstFrontier[handledBy[i]]

\* Every disposition's evidence names a version actually committed by a
\* dispatched decision, so quiet cannot be attributed to an unobserved version.
RecordedEvidence ==
    \A i \in Ids :
      inputState[i] \in {"quiet", "delivered"} =>
        evidence[i] \in committedVersions
\* With two inputs, a quiet disposition handled after an earlier dispatched
\* delivery must be attributed to the version that delivery froze; the later
\* input cannot be swallowed by a checkpoint recomputed during replay.
QuietAfterDelivery ==
    \A i \in Ids :
      inputState[i] = "quiet" =>
        \A k \in Ops :
          (firstVersion[k] /= Sentinel /\ k < handledBy[i]) =>
            firstVersion[k] = evidence[i]
====
