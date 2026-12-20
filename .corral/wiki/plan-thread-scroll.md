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

Chat renders a turn’s leading system lines as separate thread rows, outside
the message’s intrinsic height estimate. Split the raw events before removing
replies, since a reply also ends setup. When a question or plan arrives during
a live turn, the rows move with its first posted message. The saved message
list receives a stable setup array while further work streams.

Factory’s live listener runs before Reins and flushes buffered transcript lines
on `plan.session`, since the final events can still be waiting for a frame.
On completion Reins copies setup from the live transcript into the thread
cache in the same update, fetching the session if the transcript is missing.
On reload Reins supplies `turnSetup` alongside `turnSteps`, so no disclosure
needs to open. Older Factory runs lack that summary and retain their system
lines in the disclosure.
