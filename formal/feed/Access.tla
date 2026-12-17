---- MODULE Access ----
CONSTANTS Scope, Grant, Confirm
VARIABLES actor, delegated, hidden, access, current, phase, approved, leak, revoked, bypass
vars == <<actor, delegated, hidden, access, current, phase, approved, leak, revoked, bypass>>
actors == {"owner","target","captain","creator","sibling","outside"}
levels == {"all","main","none"}
Init == /\ actor = "owner" /\ delegated = FALSE /\ hidden = TRUE
        /\ access = "all" /\ current = TRUE /\ phase = "idle" /\ approved = FALSE
        /\ leak = FALSE /\ revoked = FALSE /\ bypass = FALSE
Eligible == access = "all" \/ (access = "main" /\ ~delegated)
Valid == current /\ Eligible
Member == actor \in {"target","captain"} \/ (actor = "creator" /\ delegated)
Allowed == actor = "owner" \/ (~hidden /\ Member /\ Valid)
Choose == /\ actor' \in actors
          /\ UNCHANGED <<delegated,hidden,access,current,phase,approved,leak,revoked,bypass>>
Change == /\ access' \in levels /\ current' = FALSE
          /\ UNCHANGED <<actor,delegated,hidden,phase,approved,leak,revoked,bypass>>
Setup == /\ phase = "idle" /\ actor = "owner"
         /\ hidden' \in BOOLEAN /\ delegated' \in BOOLEAN
         /\ access = "all" \/ (access = "main" /\ ~delegated')
         /\ current' = TRUE
         /\ UNCHANGED <<actor,access,phase,approved,leak,revoked,bypass>>
Inspect == /\ Allowed \/ ~Scope
           /\ leak' = (leak \/ ~Allowed)
           /\ UNCHANGED <<actor,delegated,hidden,access,current,phase,approved,revoked,bypass>>
Edit == /\ Allowed
        /\ phase' = "idle" /\ approved' = FALSE
        /\ UNCHANGED <<actor,delegated,hidden,access,current,leak,revoked,bypass>>
Step(a,b) == /\ phase = a /\ phase' = b
             /\ Valid \/ (~Grant /\ a # "idle")
             /\ revoked' = (revoked \/ ~Valid)
             /\ UNCHANGED <<actor,delegated,hidden,access,current,approved,leak,bypass>>
Approve == /\ phase = "ready" /\ Valid /\ (actor = "owner" \/ ~Confirm)
           /\ approved' = (actor = "owner") /\ phase' = "sync"
           /\ UNCHANGED <<actor,delegated,hidden,access,current,leak,revoked,bypass>>
Send == /\ phase = "sync" /\ (Valid \/ ~Grant)
        /\ revoked' = (revoked \/ ~Valid)
        /\ bypass' = (bypass \/ ~approved)
        /\ phase' = "idle" /\ approved' = FALSE
        /\ UNCHANGED <<actor,delegated,hidden,access,current,leak>>
Next == Choose \/ Change \/ Setup \/ Inspect \/ Edit \/ Step("idle","read")
        \/ Step("read","model") \/ Step("model","ready") \/ Approve \/ Send
NoLeak == ~leak
CurrentGrant == ~revoked
OwnerConfirmed == ~bypass
====
