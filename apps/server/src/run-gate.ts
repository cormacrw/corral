import type { GlobalStatus } from '@corral/contracts'

// The kill switch (PRD §7.11) and the update hold, read by everything in
// Factory that starts work: the scheduler and merges. Reins' turns have their
// own pause (D36).
export class RunGate {
  stopped = false
  updating = false

  // Nothing new is claimed and nothing merges
  get halted(): boolean {
    return this.stopped || this.updating
  }

  get status(): GlobalStatus {
    return { stopped: this.stopped, updating: this.updating }
  }
}
