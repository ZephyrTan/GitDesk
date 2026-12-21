export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)))

// Fractions follow the available width. If it shrinks, share the remaining space
// between the two outer columns without covering the merge controls.
export const mergeMin = 184
export const resultMin = 270
export const defaultSide = 1 / 3.15
export function conflictWidths(width: number, ours = defaultSide, theirs = defaultSide) {
  const min = mergeMin
  const available = width - resultMin
  let left = Math.max(min, Math.round(width * ours))
  let right = Math.max(min, Math.round(width * theirs))
  if (left + right > available) {
    left = clamp((available * left) / (left + right), min, available - min)
    right = available - left
  }
  return { left, right, available }
}
