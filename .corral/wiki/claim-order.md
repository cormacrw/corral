# Developer claim order

Developer and designer authoring claims sort by priority, then previously claimed Ready work before new Ready work, then
creation time and id. The lease epoch remains positive after release, even for a spike or a run that never created a branch. The same total order
is used for every PLACE_BATCH page; dependency filters and runner placement
continue to skip blocked candidates without leasing them.

Reviewer claims retain priority, creation time and id ordering.
Implementation: apps/factory-svc/src/claim.ts. Regression scenarios, including tied
timestamps and placement across the boundary between returning and new work, are in claim.test.ts.
