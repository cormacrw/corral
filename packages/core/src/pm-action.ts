type PmActionStatus = 'pending' | 'executing' | 'confirmed' | 'cancelled' | 'failed'

// A pending action is stored on its conversation message. The message owns
// the action's id, session and proposing turn; this snapshot owns the inputs.
// Since Reins (D36) every card is an app tool's: Confirm calls `tool` of
// `app` again with the human's approval and the tool's own `prepared`.
export interface PmAction {
  // The app owning the tool; absent on cards from before Reins (Factory's)
  app?: string
  tool: string
  input: Record<string, unknown>
  summary: string
  status: PmActionStatus
  targetId: string | null
  error: string | null
  result: unknown
  // The tool's binding for the card, handed back unchanged on Confirm
  prepared?: unknown
}
