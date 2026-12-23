/** Die sizes the app can roll (W4 … W20). */
export const DIE_SIDES = [4, 6, 8, 10, 12, 20] as const

export type DieSides = (typeof DIE_SIDES)[number]

export function isDieSides(value: unknown): value is DieSides {
  return typeof value === 'number' && (DIE_SIDES as readonly number[]).includes(value)
}

/**
 * Choices in Freies Würfeln. A W100 is rolled as two W10, so it isn't in DIE_SIDES (which weapons
 * and the save format use).
 */
export const FREE_ROLL_SIDES = [...DIE_SIDES, 100] as const

export type FreeRollSides = (typeof FREE_ROLL_SIDES)[number]

export interface PercentileRoll {
  value: number
  tens: number
  ones: number
}

/** Adds up pairs of a tens die (0, 10 … 90) and a W10 (1 … 10), giving 1 … 100 each. */
export function percentileRolls(values: number[]): PercentileRoll[] {
  return Array.from({ length: Math.floor(values.length / 2) }, (_, i) => {
    const tens = values[2 * i]!
    const ones = values[2 * i + 1]!
    return { value: tens + ones, tens, ones }
  })
}
