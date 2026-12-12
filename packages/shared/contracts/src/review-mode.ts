import { REVIEW_MODE_CHOICES } from '@corral/core'
import { z } from 'zod'

// A review mode the PM may choose for a parent task or a project's default (D27)
export const reviewModeInput = z.enum(REVIEW_MODE_CHOICES, { error: `reviewMode must be one of ${REVIEW_MODE_CHOICES.join(', ')}` }).optional()
