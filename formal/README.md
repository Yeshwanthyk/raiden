# Formal models

`pnpm formal [suite ...]` checks the models. Each suite's own README or model header says what it covers.

A model can go stale without failing, because most suites never read the code they describe. [reviewed.txt](reviewed.txt) lists the source files each suite describes and the hash of each one when someone last compared the two. `pnpm check` warns when a listed file has changed, moved or gone. `pnpm formal` prints the same message after the suites and fails. To clear it, read the change against the model, fix the model if they disagree, then run `pnpm formal --reviewed <suite>` and commit reviewed.txt. The command takes one suite at a time and checks nothing itself: it records that you did. List only files whose behavior the model describes, since a longer list gets ignored.
