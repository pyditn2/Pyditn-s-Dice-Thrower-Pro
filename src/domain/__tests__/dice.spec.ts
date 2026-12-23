import { describe, expect, it } from 'vitest'

import { DIE_SIDES, isDieSides, percentileRolls } from '../dice'

describe('W100', () => {
  it('covers 1 to 100 exactly once over all combinations of the two dice', () => {
    const values: number[] = []
    for (let tens = 0; tens <= 90; tens += 10) {
      for (let ones = 1; ones <= 10; ones++) values.push(percentileRolls([tens, ones])[0]!.value)
    }
    expect(values.sort((a, b) => a - b)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
  })

  it('pairs the dice in the order they were thrown', () => {
    expect(percentileRolls([30, 7, 0, 10, 90, 10])).toEqual([
      { value: 37, tens: 30, ones: 7 },
      { value: 10, tens: 0, ones: 10 },
      { value: 100, tens: 90, ones: 10 },
    ])
  })

  it('is not available as a weapon damage die', () => {
    expect(DIE_SIDES).not.toContain(100)
    expect(isDieSides(100)).toBe(false)
  })
})
