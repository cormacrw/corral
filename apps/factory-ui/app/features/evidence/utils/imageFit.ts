interface Size { width: number, height: number }

// Whether an image fitted whole into a stage, at no more than its own size,
// leaves room at the sides, so the stage's width would show it larger. A
// phone screenshot on a phone gains about a sixth, which is worth having.
export function widens(natural: Size, stage: Size): boolean {
  if (natural.width <= 0 || natural.height <= 0 || stage.width <= 0 || stage.height <= 0) return false
  const fitted = natural.width * Math.min(1, stage.width / natural.width, stage.height / natural.height)
  return stage.width >= fitted * 1.02
}
