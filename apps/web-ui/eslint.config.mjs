// @ts-check
import withNuxt from './.nuxt/eslint.config.mjs'
import { webLint } from '../../packages/frontend/ui/eslint.shared.mjs'

export default withNuxt(...webLint({ shell: true }))
