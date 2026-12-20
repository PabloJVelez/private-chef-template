type Capacity = { min_party_size?: number | null; max_party_size?: number | null }

/** The pilot's request range intersected with this experience's inclusive capacity. */
export function partySizeLimits(experience?: Capacity) {
  const min = Math.max(2, experience?.min_party_size ?? 2)
  const max = Math.min(50, experience?.max_party_size ?? 50)
  const message = min > max
    ? 'No supported party size for this experience. Choose another experience.'
    : `Choose between ${min} and ${max} guests for this experience.`
  return { min, max, message }
}
