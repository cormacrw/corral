# Library sources

`Sources.reconcile` reads Factory projects across schemas (D35) at Library
initialisation, before sync and on the 15-second librarian sweep. A sweep
with no changes needs one query. A zero sync interval still discovers
repositories. The demo uses zero because its runner cannot read GitHub.

- GitHub names compare case-insensitively. Factory has a unique repository
  constraint, but case variants can refer to one repository. The oldest
  project wins, with the project ID as tie-breaker.
- Removing one kind deletes only that source. The same transaction sets
  `library.projects.sources_removed` so sweeps leave the repository alone.
  Manual Add validates with GitHub, clears the flag and fills missing kinds.
- A changed Factory branch resets cursors. A GitHub read that returns after
  the switch can only stage items if its source still has the branch it read.
- Reconciliation never prunes. A paused project is included, and an old
  repository keeps syncing after a project moves or is deleted.
