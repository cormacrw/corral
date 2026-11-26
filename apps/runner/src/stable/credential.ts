import { randomBytes } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readIfExists } from './util.ts'

// What this runner presents to Stable (D34): its own machine credential once
// it has one, else the join token it was started with, else the network's
// shared runner token (D25). The credential lives in <dataDir>/stable-credential,
// readable only by the runner's user.
export class Credentials {
  #credential: string | null
  #joinToken: string | undefined
  #runnerToken: string | undefined
  #file: string

  private constructor(file: string, credential: string | null, tokens: { joinToken?: string | undefined, runnerToken?: string | undefined }) {
    this.#file = file
    this.#credential = credential
    this.#joinToken = tokens.joinToken
    this.#runnerToken = tokens.runnerToken
  }

  static async load(dataDir: string, tokens: { joinToken?: string | undefined, runnerToken?: string | undefined }): Promise<Credentials> {
    const file = join(dataDir, 'stable-credential')
    const saved = (await readIfExists(file))?.trim() || null
    return new Credentials(file, saved, tokens)
  }

  token(): string | undefined {
    return this.#credential ?? this.#joinToken ?? this.#runnerToken
  }

  get enrolled(): boolean {
    return this.#credential !== null
  }

  // Stable issues one when a join token is used up; it replaces the token
  async save(credential: string): Promise<void> {
    this.#credential = credential
    await mkdir(join(this.#file, '..'), { recursive: true })
    const temporary = `${this.#file}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(temporary, `${credential}\n`, { mode: 0o600 })
    await rename(temporary, this.#file)
  }
}
