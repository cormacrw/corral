import { execFile } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'

const exec = promisify(execFile)

const dirs: string[] = []
const controllers: AbortController[] = []
const runs: Promise<unknown>[] = []
const servers: Server[] = []
afterEach(async () => {
  controllers.splice(0).forEach(controller => controller.abort())
  await Promise.allSettled(runs.splice(0))
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function fixture(options: { mac?: boolean, redeploy?: boolean, offline?: boolean, dirty?: boolean, current?: boolean, busy?: boolean, fail?: boolean, auto?: boolean, forged?: boolean, untrusted?: boolean } = {}) {
  // Resolved because the updater refuses symlinks anywhere in a path, and the
  // temporary folder is behind one on macOS
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'host-updater-')))
  dirs.push(dir)
  await Promise.all(['scripts/deploy', 'deploy/runner', 'data', 'bin'].map(path => mkdir(join(dir, path), { recursive: true })))
  await copyFile(resolve('../../scripts/deploy/runner-update.sh'), join(dir, 'scripts/deploy/runner-update.sh'))
  await copyFile(resolve('../../scripts/deploy/runner-update-io.py'), join(dir, 'scripts/deploy/runner-update-io.py'))
  const target = 'a'.repeat(40)
  const token = options.mac ? 'machine_fixture1234567890' : 'fixture-secret'
  await writeFile(join(dir, 'data/stable-credential'), token)
  let probes = 0
  const server = createServer((request, response) => {
    if (request.url !== '/runner/version' || request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end()
      return
    }
    response.setHeader('content-type', 'application/json')
    probes++
    response.end(JSON.stringify({ commit: options.redeploy && probes > 1 ? 'd'.repeat(40) : target }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing fixture listener')
  const status = { commit: options.current ? target : 'b'.repeat(40), serverCommit: options.forged ? 'c'.repeat(40) : target, behind: !options.current, draining: options.auto !== false, updateRequested: false, idle: !options.busy, activeRunCount: options.busy ? 1 : 0 }
  await writeFile(join(dir, 'data/update-status.json'), JSON.stringify(status))
  await writeFile(join(dir, 'bin/uname'), `#!/bin/sh
echo ${options.mac ? 'Darwin' : 'Linux'}
`)
  await writeFile(join(dir, 'bin/flock'), '#!/bin/sh\nexit 1\n')
  await writeFile(join(dir, 'bin/git'), `#!/bin/sh
printf 'git %s\\n' "$*" >> "$FIXTURE/events"
if [ "$1" = merge-base ]; then ${options.untrusted ? 'exit 1' : 'exit 0'}; fi
if [ "$1" = status ]; then ${options.dirty ? 'echo " M Dockerfile"' : ':'}; fi
exit 0
`)
  await writeFile(join(dir, 'bin/docker'), `#!/bin/sh
if [ "$1" = inspect ]; then
  ${options.offline ? 'exit 1' : ':'}
  echo '${JSON.stringify([{ State: { Running: true }, Mounts: [{ Destination: '/data/runner', Source: options.mac ? '/vm/volume' : join(dir, 'data') }], Config: { Env: [`CORRAL_SERVER_URL=http://127.0.0.1:${address.port}`, ...(options.mac ? [] : ['CORRAL_RUNNER_TOKEN=fixture-secret']), `CORRAL_BUILD_SHA=${status.commit}`] } }])}'
  exit 0
fi
printf 'docker %s SHA=%s\\n' "$*" "$CORRAL_BUILD_SHA" >> "$FIXTURE/events"
if [ "$1" = exec ]; then
  [ "$2 $3 $4 $5 $7" = "-i corral-remote-runner python3 - /data/runner" ] || exit 90
  operation=$6
  shift 7
  exec python3 - "$operation" "$FIXTURE/data" "$@"
fi
case "$*" in
  *'up -d'*) jq -e '.idle and .activeRunCount == 0' "$FIXTURE/data/update-status.json" >/dev/null || exit 99 ;;
  *'build runner')
    cp "$FIXTURE/data/updater-result.json" "$FIXTURE/build-result.json" || exit 98
    ${options.fail ? 'exit 1' : 'exit 0'} ;;
esac
`)
  await Promise.all(['git', 'docker', 'uname', 'flock'].map(name => chmod(join(dir, 'bin', name), 0o755)))
  const controller = new AbortController()
  controllers.push(controller)
  return {
    dir, status,
    run: () => {
      const running = exec('bash', [join(dir, 'scripts/deploy/runner-update.sh')], { env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, FIXTURE: dir }, signal: controller.signal, timeout: 15_000 })
      runs.push(running)
      void running.catch(() => {}) // Cleanup owns errors if an earlier assertion fails.
      return running
    },
    events: () => readFile(join(dir, 'events'), 'utf8')
  }
}

it('builds the exact server commit, waits for terminal run reports, then replaces only the runner', async () => {
  const f = await fixture({ busy: true })
  const running = f.run()
  await expect.poll(f.events, { timeout: 10_000 }).toContain('build runner')
  expect(await f.events()).not.toContain('up -d')
  await writeFile(join(f.dir, 'data/update-status.json'), JSON.stringify({ ...f.status, idle: true, activeRunCount: 0 }))
  await running
  const events = await f.events()
  expect(events).toContain(`checkout --detach ${'a'.repeat(40)}`)
  expect(events).toContain(`up -d --no-build runner SHA=${'a'.repeat(40)}`)
}, 20_000)

it('does nothing and logs when current', async () => {
  const f = await fixture({ current: true })
  expect((await f.run()).stdout).toContain('up to date')
  await expect(f.events()).rejects.toThrow('ENOENT')
})

it('leaves manual-only behind runners working', async () => {
  const f = await fixture({ auto: false })
  expect((await f.run()).stdout).toContain('automatic updates disabled')
  await expect(f.events()).rejects.toThrow('ENOENT')
})

it('reports a failed build without replacing the old container', async () => {
  const f = await fixture({ fail: true })
  await expect(f.run()).rejects.toThrow()
  expect(await f.events()).not.toContain('up -d')
  const first = JSON.parse(await readFile(join(f.dir, 'data/updater-result.json'), 'utf8'))
  expect(first).toMatchObject({ state: 'failed', target: 'a'.repeat(40) })
  await expect(f.run()).rejects.toThrow()
  const retry = JSON.parse(await readFile(join(f.dir, 'data/updater-result.json'), 'utf8'))
  expect(retry.state).toBe('failed')
  expect(retry.attempt).not.toBe(first.attempt)
}, 20_000)

it('rejects a forged volume SHA before fetching or selecting deployment code', async () => {
  const f = await fixture({ forged: true })
  await expect(f.run()).rejects.toMatchObject({ stdout: expect.stringContaining('Untrusted runner target') })
  await expect(f.events()).rejects.toThrow('ENOENT')
})

it('rejects an authenticated server target outside reviewed main history', async () => {
  const f = await fixture({ untrusted: true })
  await expect(f.run()).rejects.toMatchObject({ stdout: expect.stringContaining('outside trusted origin/main') })
  expect(await f.events()).not.toContain('checkout')
  expect(await f.events()).not.toContain('docker compose')
})

it('does not overwrite or chmod host files through feedback symlinks', async () => {
  const f = await fixture()
  const sentinel = join(f.dir, 'host-file')
  await writeFile(sentinel, 'host sentinel', { mode: 0o600 })
  await symlink(sentinel, join(f.dir, 'data/updater-result.json.tmp'))
  await symlink(sentinel, join(f.dir, 'data/updater-result.json'))
  await f.run()
  expect(await readFile(sentinel, 'utf8')).toBe('host sentinel')
  expect((await stat(sentinel)).mode & 0o777).toBe(0o600)
  expect(JSON.parse(await readFile(join(f.dir, 'data/updater-result.json'), 'utf8')).state).toBe('restarting')
}, 20_000)

it('pins the feedback directory when a parent is concurrently replaced by a symlink', async () => {
  const f = await fixture()
  const outside = join(f.dir, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'updater-result.json'), 'host sentinel', { mode: 0o600 })
  const script = `
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location('boundary', sys.argv[1])
boundary = importlib.util.module_from_spec(spec)
spec.loader.exec_module(boundary)
data, outside = sys.argv[2:]
original = boundary.os.replace
def race(source, destination, **kwargs):
    os.rename(data, data + '-original')
    os.symlink(outside, data)
    original(source, destination, **kwargs)
boundary.os.replace = race
boundary.feedback(data, 'target', 'building', '', 'attempt')
`
  await exec('python3', ['-c', script, join(f.dir, 'scripts/deploy/runner-update-io.py'), join(f.dir, 'data'), outside])
  expect(await readFile(join(outside, 'updater-result.json'), 'utf8')).toBe('host sentinel')
  expect((await stat(join(outside, 'updater-result.json'))).mode & 0o777).toBe(0o600)
  expect(JSON.parse(await readFile(join(f.dir, 'data-original/updater-result.json'), 'utf8')).state).toBe('building')
  await expect(exec('python3', [join(f.dir, 'scripts/deploy/runner-update-io.py'), 'feedback', join(f.dir, 'data'), 'target', 'failed', '', 'attempt'])).rejects.toThrow()
})

it('does not follow a temporary symlink swapped in before fchmod', async () => {
  const f = await fixture()
  const sentinel = join(f.dir, 'host-file')
  await writeFile(sentinel, 'host sentinel', { mode: 0o600 })
  const script = `
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location('boundary', sys.argv[1])
boundary = importlib.util.module_from_spec(spec)
spec.loader.exec_module(boundary)
data, sentinel = sys.argv[2:]
original = boundary.os.fchmod
def race(fd, mode):
    for name in os.listdir(data):
        if name.startswith('.updater-'):
            os.unlink(os.path.join(data, name))
            os.symlink(sentinel, os.path.join(data, name))
    original(fd, mode)
boundary.os.fchmod = race
boundary.feedback(data, 'target', 'building', '', 'attempt')
`
  await expect(exec('python3', ['-c', script, join(f.dir, 'scripts/deploy/runner-update-io.py'), join(f.dir, 'data'), sentinel])).rejects.toThrow()
  expect(await readFile(sentinel, 'utf8')).toBe('host sentinel')
  expect((await stat(sentinel)).mode & 0o777).toBe(0o600)
})

it('uses the Mac volume credential and serializes builds while the runner drains', async () => {
  const f = await fixture({ mac: true, busy: true })
  const running = f.run()
  const result = async () => JSON.parse(await readFile(join(f.dir, 'data/updater-result.json'), 'utf8'))
  await expect.poll(result, { timeout: 10_000 }).toMatchObject({ state: 'waiting' })
  await f.run()
  expect(await f.events()).not.toContain('up -d')
  await writeFile(join(f.dir, 'data/update-status.json'), JSON.stringify({ ...f.status, idle: true, activeRunCount: 0 }))
  await running
  const events = await f.events()
  expect(events.match(/ build runner/g)).toHaveLength(1)
  expect(events).toContain(`checkout --detach ${f.status.serverCommit}`)
  expect(JSON.parse(await readFile(join(f.dir, 'build-result.json'), 'utf8'))).toMatchObject({ state: 'building', target: f.status.serverCommit })
  expect(events).toContain(`up -d --no-build runner SHA=${f.status.serverCommit}`)
  expect(await result()).toMatchObject({ state: 'restarting', target: f.status.serverCommit })
}, 20_000)

it.each([{ fail: true }, { dirty: true }])('reports Mac failures with the launchd log and retains the runner %o', async (options) => {
  const f = await fixture({ mac: true, ...options })
  await expect(f.run()).rejects.toThrow()
  expect(await f.events()).not.toContain('up -d')
  expect(JSON.parse(await readFile(join(f.dir, 'data/updater-result.json'), 'utf8'))).toMatchObject({
    state: 'failed', error: expect.stringContaining('~/Library/Logs/corral-runner-update.log')
  })
})

it.each([{ forged: true }, { untrusted: true }])('refuses untrusted Mac deployments %o', async (options) => {
  const f = await fixture({ mac: true, ...options })
  await expect(f.run()).rejects.toThrow()
  const events = await f.events()
  expect(events).toContain('credential /data/runner')
  expect(events).toContain('status /data/runner')
  if ('forged' in options) expect(events).not.toContain('git fetch')
  else expect(events).toContain('git merge-base')
  expect(events).not.toContain('checkout')
  expect(events).not.toContain('docker compose')
})

it('defers replacement if the authenticated release changes during a Mac build', async () => {
  const f = await fixture({ mac: true, redeploy: true })
  await f.run()
  const events = await f.events()
  expect(events).toContain('build runner')
  expect(events).not.toContain('up -d')
  expect(events).not.toContain('failed')
})

it('quietly skips a tick when Docker Desktop is down', async () => {
  const f = await fixture({ mac: true, offline: true })
  expect(await f.run()).toMatchObject({ stdout: '', stderr: '' })
  await expect(f.events()).rejects.toThrow('ENOENT')
})

it('enables auto-update before Mac join and replaces the same per-user agent on rejoin', async () => {
  const { dir } = await fixture({ mac: true })
  const home = join(dir, 'Mac & Home')
  const deploy = join(dir, 'scripts/deploy')
  for (const file of ['join.sh', 'compose.sh', 'build-sha.sh', 'install-runner-update.sh', 'corral-runner-update.plist']) {
    await copyFile(resolve('../../scripts/deploy', file), join(deploy, file))
  }
  await writeFile(join(dir, 'deploy/runner/.env'), 'CORRAL_GIT_AUTHOR_NAME=Test\nCORRAL_GIT_AUTHOR_EMAIL=test@example.org\n')
  await writeFile(join(dir, 'bin/docker'), `#!/bin/sh
case "$*" in
  *'up -d --build') grep -qx CORRAL_RUNNER_AUTO_UPDATE=true deploy/runner/.env || exit 1 ;;
  *'logs runner') echo 'runner connected' ;;
esac
`)
  await writeFile(join(dir, 'bin/launchctl'), `#!/bin/sh
case "$1" in
  bootout) [ "$2" = "gui/$(id -u)/com.corral.runner-update" ] && rm "$HOME/loaded" ;;
  bootstrap)
    [ "$2" = "gui/$(id -u)" ] && [ -f "$3" ] && [ ! -e "$HOME/loaded" ] || exit 1
    echo "$3" > "$HOME/loaded" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  const run = () => exec(join(deploy, 'join.sh'), ['--url', 'http://stable', '--token', 'join_test', '--name', 'mac'], {
    env: { ...process.env, HOME: home, FIXTURE: dir, PATH: `${dir}/bin:${process.env.PATH}` }
  })
  await run()
  await run()
  const plist = (await readFile(join(home, 'loaded'), 'utf8')).trim()
  expect(plist).toBe(join(home, 'Library/LaunchAgents/com.corral.runner-update.plist'))
  const job = await exec('python3', ['-c', 'import json, plistlib, sys; print(json.dumps(plistlib.load(open(sys.argv[1], "rb"))))', plist])
  const log = join(home, 'Library/Logs/corral-runner-update.log')
  expect(JSON.parse(job.stdout)).toMatchObject({
    ProgramArguments: ['/bin/bash', join(deploy, 'runner-update.sh')],
    RunAtLoad: true, StartInterval: 60, StandardOutPath: log, StandardErrorPath: log
  })
})
