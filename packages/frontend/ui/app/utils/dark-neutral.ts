export const DARK_NEUTRALS = ['slate', 'gray', 'zinc', 'neutral', 'stone', 'mauve', 'olive', 'mist', 'taupe'] as const
export type DarkNeutral = typeof DARK_NEUTRALS[number]
export const DARK_NEUTRAL_KEY = 'corral.device.darkNeutral'

export function parseDarkNeutral(value: unknown): DarkNeutral {
  return DARK_NEUTRALS.includes(value as DarkNeutral) ? value as DarkNeutral : 'neutral'
}

export function readDarkNeutral(): DarkNeutral {
  try {
    return parseDarkNeutral(localStorage.getItem(DARK_NEUTRAL_KEY))
  } catch {
    return 'neutral'
  }
}

// Runs in the static head before the app or its styles paint. Keep the same
// validation as the composable; storage may be blocked in sandboxed previews.
export const darkNeutralInit = `try { var v = localStorage.getItem('${DARK_NEUTRAL_KEY}'); document.documentElement.dataset.darkNeutral = ${JSON.stringify(DARK_NEUTRALS)}.includes(v) ? v : 'neutral' } catch {}`
