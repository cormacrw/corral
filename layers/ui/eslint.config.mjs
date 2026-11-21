// @ts-check
import withNuxt from './.nuxt/eslint.config.mjs'
import { webLint } from './eslint.shared.mjs'

export default withNuxt(...webLint())
