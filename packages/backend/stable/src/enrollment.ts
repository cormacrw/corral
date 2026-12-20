import { bearerTokenMatches } from '@corral/app-tools'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Enroller } from './hub.ts'
import { JOIN_TOKEN_TTL_MS } from '@corral/stable-protocol/status'

// Join tokens and the per-machine credentials they're swapped for (D34).
// Only hashes are stored. A token works once, within JOIN_TOKEN_TTL_MS; the
// runner keeps its credential and presents it from then on, until the machine
// is forgotten.

const JOIN_PREFIX = 'join_'
const MACHINE_PREFIX = 'machine_'

export interface EnrolledMachine {
  runnerId: string
  name: string
  credentialHash: string
  enrolledAt: string
  lastSeenAt: string
}

export interface EnrollmentState {
  joinTokens: { hash: string, name: string | null, expiresAt: string }[]
  machines: EnrolledMachine[]
}

// Where enrollment is kept: the `stable` schema of the Corral database (D35),
// written by whichever process hosts Stable
export interface EnrollmentStorage {
  pausedIds(): Promise<string[]>
  setPaused(runnerId: string, paused: boolean): Promise<void>
  load(): Promise<EnrollmentState>
  save(state: EnrollmentState): Promise<void>
}

export class Enrollment implements Enroller {
  #storage: EnrollmentStorage | null
  #paused = new Set<string>()
  #data: EnrollmentState
  #now: () => number
  #saving: Promise<void> = Promise.resolve()

  // Without storage, nothing survives a restart (tests)
  constructor(storage: EnrollmentStorage | null = null, now: () => number = Date.now, state: EnrollmentState = { joinTokens: [], machines: [] }) {
    this.#storage = storage
    this.#now = now
    this.#data = state
  }

  static async open(storage: EnrollmentStorage, now: () => number = Date.now): Promise<Enrollment> {
    const enrollment = new Enrollment(storage, now)
    await enrollment.load()
    return enrollment
  }

  // Reads what storage holds, replacing what's in memory
  async load(): Promise<void> {
    if (!this.#storage) return
    this.#data = await this.#storage.load()
    this.#paused = new Set(await this.#storage.pausedIds())
  }

  paused(runnerId: string): boolean {
    return this.#paused.has(runnerId)
  }

  setPaused(runnerId: string, paused: boolean): Promise<void> {
    const write = this.#saving.then(async () => {
      await this.#storage?.setPaused(runnerId, paused)
      if (paused) this.#paused.add(runnerId)
      else this.#paused.delete(runnerId)
    })
    this.#saving = write.catch(() => {})
    return write
  }

  // Resolves once every change so far is stored
  settled(): Promise<void> {
    return this.#saving
  }

  issue(name: string | null = null): { token: string, expiresAt: string } {
    const token = JOIN_PREFIX + randomBytes(24).toString('base64url')
    const expiresAt = new Date(this.#now() + JOIN_TOKEN_TTL_MS).toISOString()
    this.#prune()
    this.#data.joinTokens.push({ hash: hash(token), name, expiresAt })
    this.#save()
    return { token, expiresAt }
  }

  // What a bearer token on a runner socket is: a join token, a machine
  // credential, or neither
  check(bearer: string): { kind: 'join', token: string } | { kind: 'machine', runnerId: string } | null {
    if (bearer.startsWith(JOIN_PREFIX)) {
      const hashed = hash(bearer)
      const known = this.#data.joinTokens.some(t => same(t.hash, hashed) && Date.parse(t.expiresAt) > this.#now())
      return known ? { kind: 'join', token: bearer } : null
    }
    if (bearer.startsWith(MACHINE_PREFIX)) {
      const hashed = hash(bearer)
      const machine = this.#data.machines.find(m => same(m.credentialHash, hashed))
      return machine ? { kind: 'machine', runnerId: machine.runnerId } : null
    }
    return null
  }

  // Uses up the token; a runner that joins again under the same ID gets a
  // new credential and the old one stops working
  enroll(token: string, runnerId: string, name: string): string | null {
    this.#prune()
    const hashed = hash(token)
    const index = this.#data.joinTokens.findIndex(t => same(t.hash, hashed))
    if (index < 0) return null
    const joined = this.#data.joinTokens.splice(index, 1)[0]!
    const credential = MACHINE_PREFIX + randomBytes(32).toString('base64url')
    const now = new Date(this.#now()).toISOString()
    this.#data.machines = this.#data.machines.filter(m => m.runnerId !== runnerId)
    this.#data.machines.push({ runnerId, name: joined.name || name, credentialHash: hash(credential), enrolledAt: now, lastSeenAt: now })
    this.#save()
    return credential
  }

  seen(runnerId: string, name: string): void {
    const machine = this.#data.machines.find(m => m.runnerId === runnerId)
    if (!machine) return
    machine.lastSeenAt = new Date(this.#now()).toISOString()
    machine.name = name
    this.#save()
  }

  forget(runnerId: string): void {
    const before = this.#data.machines.length
    this.#data.machines = this.#data.machines.filter(m => m.runnerId !== runnerId)
    if (this.#data.machines.length !== before) this.#save()
    // Gone from memory at once; the stored row follows behind any pause still being written
    this.#paused.delete(runnerId)
    this.#saving = this.setPaused(runnerId, false).catch((error: unknown) => {
      console.error(`Could not clear the pause of forgotten machine ${runnerId}`, error)
    })
  }

  enrolled(runnerId: string): boolean {
    return this.#data.machines.some(m => m.runnerId === runnerId)
  }

  #prune(): void {
    this.#data.joinTokens = this.#data.joinTokens.filter(t => Date.parse(t.expiresAt) > this.#now())
  }

  // Answers come from memory at once; writes go out in order behind them
  #save(): void {
    const storage = this.#storage
    if (!storage) return
    const snapshot = structuredClone(this.#data)
    this.#saving = this.#saving.then(() => storage.save(snapshot)).catch((error: unknown) => {
      console.error('Could not save Stable\'s machines', error)
    })
  }
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function same(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
}

// Compares a bearer header with the shared runner token in constant time
export function sharedTokenMatches(header: string | undefined, token: string): boolean {
  return bearerTokenMatches(header, token)
}
