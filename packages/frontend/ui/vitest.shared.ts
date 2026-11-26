import { checkCpus } from '../../../scripts/check-cpus.ts'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

// The test config for the shell and every layer. Nuxt's aliases, so tests
// import code the way the app does: `#layers/<name>/` for a layer and `@` for
// stock shadcn-vue. `~` is the shell's own app folder, and only the shell
// uses it. Component tests compile .vue files and opt into a DOM with
// @vitest-environment.
// A layer's alias is its Nuxt name: `ui` is this package, any other is apps/<name>-ui
const ui = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '')
const apps = fileURLToPath(new URL('../../../apps', import.meta.url))

export function webTestConfig(appDir: URL) {
  return defineConfig({
    test: { maxWorkers: checkCpus(), setupFiles: [fileURLToPath(new URL('./vitest.setup.ts', import.meta.url))] },
    plugins: [vue()],
    resolve: {
      alias: [
        { find: /^#layers\/ui\//, replacement: `${ui}/` },
        { find: /^#layers\/([a-z]+)\//, replacement: `${apps}/$1-ui/` },
        { find: /^@\//, replacement: `${ui}/app/` },
        { find: /^~\//, replacement: `${fileURLToPath(appDir)}/` }
      ]
    }
  })
}
