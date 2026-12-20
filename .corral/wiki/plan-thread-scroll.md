# Plan thread scrolling

`usePlanThreadScroll` owns the scroll policy for the conversation and live transcript in `PlanConversation`.

Each view supplies a viewport ref, an inner content ref and a small state
signature. Opening or switching sessions goes to the bottom, including cached
sessions and sessions ending in a question. Post-render watchers handle the
initial refs and async data independently. Metadata-only snapshots do not
reposition the reader.

While open, updates follow when the reader is within 64px of the bottom;
scrolling up stops following. A human message resumes following. Only a newly
arriving question anchors to its top, with 16px of space; opening an existing
question does not.

A ResizeObserver watches both the content and viewport, preserving the bottom
or question anchor as images, transcript steps, wrapping and layout changes
settle. Reader scrolls cancel the question anchor. Programmatic scroll events
are ignored by comparing the actual position with the last applied position.
The observer disconnects on unmount.
