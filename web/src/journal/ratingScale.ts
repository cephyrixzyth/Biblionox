export const RATING_SCALES = ['stars', 'ten', 'hundred'] as const
export type RatingScale = (typeof RATING_SCALES)[number]

/** Points in each scale for one star. Ratings are kept in quarter stars whatever is shown. */
const PER_STAR = { stars: 1, ten: 2, hundred: 20 } as const
export const SCALE_MAX = { stars: 5, ten: 10, hundred: 100 } as const
export const SCALE_STEP = { stars: 0.25, ten: 0.5, hundred: 5 } as const

export const toScale = (stars: number, scale: RatingScale) => stars * PER_STAR[scale]

/** Back to the nearest quarter star; nothing for zero. */
export function fromScale(points: number, scale: RatingScale): number | null {
  const stars = Math.round((points / PER_STAR[scale]) * 4) / 4
  return stars > 0 ? Math.min(5, stars) : null
}
