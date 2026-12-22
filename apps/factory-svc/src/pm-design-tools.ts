import { DesignLinkError, type DesignLink } from '@corral/contracts/app-links'
import { ToolError } from './errors.ts'
import type { PmToolHandlers } from './pm-tools.ts'

export interface PmDesignToolsDeps {
  // Design (D41), embedded or over HTTP; null when Factory has none
  design: () => DesignLink | null
}

// The PM's tools on Design's sessions (D41). Send to Factory freezes a
// version and opens its build's Plan session, so it is the human's: the PM
// only posts the card (D30), and Confirm makes the call.
export function pmDesignTools(deps: PmDesignToolsDeps): Pick<PmToolHandlers, 'send_to_factory'> {
  const link = () => {
    const design = deps.design()
    if (!design) throw new ToolError('Design isn\'t available in this Corral, so nothing can be sent to Factory')
    return design
  }
  const refused = (error: unknown): never => {
    if (error instanceof DesignLinkError || (error instanceof Error && 'code' in error && 'status' in error)) throw new ToolError(`Design refused this: ${error.message}`)
    throw error
  }

  return {
    send_to_factory: {
      async prepare({ input }) {
        const versions = await link().listVersions(input.sessionId).catch(refused)
        const next = (versions.at(-1)?.number ?? 0) + 1
        const note = input.note?.trim()
        return {
          input,
          summary: `Send Design session ${input.sessionId} to Factory as v${next}: freeze its current preview and open a Plan session to build it${note ? `. Note: ${note}` : ''}`,
          targetId: input.sessionId,
          taskId: null,
          projectId: null
        }
      },
      async execute({ input }) {
        const version = await link().sendVersion(input.sessionId, input.note ?? '').catch(refused)
        return { message: `Sent v${version.number} of the session. Its build is planned in Plan session ${version.planSessionId}.`, version }
      }
    }
  }
}
