// @ts-check
import withNuxt from './.nuxt/eslint.config.mjs'
import { webLint } from '../ui/eslint.shared.mjs'

export default withNuxt(...webLint())
