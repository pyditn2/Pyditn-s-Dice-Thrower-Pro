import { describe, expect, it } from 'vitest'

import { defaultSettings } from '@/persistence/schema'
import {
  mapFace,
  mapSegmentFaces,
  physicalCount,
  physicalDieFor,
  physicalSides,
  planThrows,
  roleColor,
  segmentLabels,
  segmentSpecs,
  type PhysicalDie,
} from '../diceMapping'
import type { LinkDie } from '../protocol'

function die(sides: number, patch: Partial<LinkDie> = {}): LinkDie {
  return { sides, label: `W${sides}`, role: 'free', attribute: null, ...patch }
}

describe('physicalDieFor', () => {
  it('keeps owned sizes as they are', () => {
    for (const sides of [4, 6, 8, 10, 12, 20]) {
      expect(physicalDieFor(sides)).toEqual({
        kind: 'single',
        type: `d${sides}`,
        sides,
        wanted: sides,
      })
    }
  })

  it('takes the smallest owned die whose sides are a multiple', () => {
    expect(physicalDieFor(2)).toMatchObject({ kind: 'single', sides: 4, wanted: 2 })
    expect(physicalDieFor(3)).toMatchObject({ kind: 'single', sides: 6, wanted: 3 })
    expect(physicalDieFor(5)).toMatchObject({ kind: 'single', sides: 10, wanted: 5 })
  })

  it('uses the W100 pair for 100 and for sizes only it can serve', () => {
    expect(physicalDieFor(100)).toEqual({ kind: 'pair', wanted: 100 })
    expect(physicalDieFor(50)).toEqual({ kind: 'pair', wanted: 50 })
    expect(physicalDieFor(25)).toEqual({ kind: 'pair', wanted: 25 })
  })

  it('refuses sizes nothing owned can serve', () => {
    for (const wanted of [1, 7, 9, 16, 101, 2.5, Number.NaN]) {
      expect(physicalDieFor(wanted)).toBeNull()
    }
  })
})

describe('mapFace', () => {
  // Every wanted size that can be served, over all physical faces: each value must come up
  // equally often.
  const servable = Array.from({ length: 99 }, (_, i) => i + 2).filter(
    (wanted) => physicalDieFor(wanted) !== null,
  )

  it('maps every face of a single die to each value equally often', () => {
    for (const wanted of servable) {
      const physical = physicalDieFor(wanted)!
      if (physical.kind !== 'single') continue
      const counts = new Map<number, number>()
      for (let face = 1; face <= physical.sides; face++) {
        const value = mapFace(physical, [face])
        expect(value).toBeGreaterThanOrEqual(1)
        expect(value).toBeLessThanOrEqual(wanted)
        counts.set(value, (counts.get(value) ?? 0) + 1)
      }
      expect(counts.size).toBe(wanted)
      for (const count of counts.values()) {
        expect(count).toBe(physical.sides / wanted)
      }
    }
  })

  it('maps every face of the W100 pair to each value equally often', () => {
    for (const wanted of servable) {
      const physical = physicalDieFor(wanted)!
      if (physical.kind !== 'pair') continue
      const counts = new Map<number, number>()
      for (let tens = 0; tens <= 90; tens += 10) {
        for (let ones = 1; ones <= 10; ones++) {
          const value = mapFace(physical, [tens, ones])
          expect(value).toBeGreaterThanOrEqual(1)
          expect(value).toBeLessThanOrEqual(wanted)
          counts.set(value, (counts.get(value) ?? 0) + 1)
        }
      }
      expect(counts.size).toBe(wanted)
      for (const count of counts.values()) {
        expect(count).toBe(100 / wanted)
      }
    }
  })

  it('maps a W100 face to itself', () => {
    const physical = physicalDieFor(100)!
    expect(mapFace(physical, [0, 1])).toBe(1)
    expect(mapFace(physical, [90, 10])).toBe(100)
    expect(mapFace(physical, [30, 7])).toBe(37)
  })

  it('maps a W3 from a W6', () => {
    const physical = physicalDieFor(3)!
    expect([1, 2, 3, 4, 5, 6].map((face) => mapFace(physical, [face]))).toEqual([1, 1, 2, 2, 3, 3])
  })
})

describe('planThrows', () => {
  const color = () => '#123456'

  it('splits more than 6 physical dice into segments', () => {
    const result = planThrows(
      Array.from({ length: 9 }, () => die(6)),
      color,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.segments.map((s) => s.dice.length)).toEqual([6, 3])
    expect(result.plan.segments.map((s) => s.physicalCount)).toEqual([6, 3])
  })

  it('never splits a W100 pair', () => {
    const result = planThrows(
      Array.from({ length: 4 }, () => die(100)),
      color,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.segments.map((s) => s.physicalCount)).toEqual([6, 2])
    expect(result.plan.segments.map((s) => s.dice.length)).toEqual([3, 1])
  })

  it('counts a pair as two physical dice when filling a segment', () => {
    const result = planThrows([die(100), ...Array.from({ length: 5 }, () => die(6))], color)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.segments.map((s) => s.physicalCount)).toEqual([6, 1])
    expect(result.plan.segments[0]!.dice.map((d) => d.die.sides)).toEqual([100, 6, 6, 6, 6])
  })

  it('fails with a German error for a size nothing can serve', () => {
    const result = planThrows([die(7)], color)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('W7')
  })
})

describe('segments', () => {
  it('turns a pair into tens die plus W10 and singles into themselves', () => {
    const result = planThrows([die(100), die(3)], () => '#123456')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const specs = segmentSpecs(result.plan.segments[0]!)
    expect(specs.map((s) => s.type)).toEqual(['d10tens', 'd10', 'd6'])
  })

  it('maps the faces of a segment back to the wanted values in order', () => {
    const result = planThrows([die(3), die(100)], () => '#123456')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const segment = result.plan.segments[0]!
    // W3 from a W6 showing 4; W100 from tens 30 and ones 7.
    expect(mapSegmentFaces(segment, [4, 30, 7])).toEqual([2, 37])
  })

  it('lists the captions of a segment', () => {
    const result = planThrows(
      [die(6, { label: 'MU (14)' }), die(6, { label: 'GE (12)' })],
      () => '#fff',
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(segmentLabels(result.plan.segments[0]!)).toEqual(['MU (14)', 'GE (12)'])
  })

  it('captions both dice of a W100, so the dice after it keep their own caption', () => {
    const result = planThrows([die(100), die(12)], () => '#fff')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const segment = result.plan.segments[0]!
    expect(segmentLabels(segment)).toEqual(['W100 · Zehner', 'W100 · Einer', 'W12'])
    expect(segmentLabels(segment)).toHaveLength(segmentSpecs(segment).length)
  })

  it('reports physical sides and counts', () => {
    const single: PhysicalDie = { kind: 'single', type: 'd6', sides: 6, wanted: 3 }
    const pair: PhysicalDie = { kind: 'pair', wanted: 100 }
    expect(physicalSides(single)).toBe(6)
    expect(physicalSides(pair)).toBe(100)
    expect(physicalCount(single)).toBe(1)
    expect(physicalCount(pair)).toBe(2)
  })
})

describe('roleColor', () => {
  const settings = defaultSettings()
  settings.diceColors.attribute.MU = '#111111'
  settings.diceColors.talent = '#222222'
  settings.diceColors.combat = '#333333'
  settings.diceColors.damage = '#444444'

  it('colours attribute dice like a talent check', () => {
    const mu = die(20, { role: 'attribute', attribute: 'MU' })
    settings.talentDiceInAttributeColors = true
    expect(roleColor(settings, mu)).toBe('#111111')
    settings.talentDiceInAttributeColors = false
    expect(roleColor(settings, mu)).toBe('#222222')
    expect(roleColor(settings, die(20, { role: 'attribute', attribute: null }))).toBe('#222222')
  })

  it('colours combat and damage dice by their role', () => {
    expect(roleColor(settings, die(20, { role: 'combat' }))).toBe('#333333')
    expect(roleColor(settings, die(6, { role: 'damage' }))).toBe('#444444')
  })

  it('colours free dice like Freies Würfeln: W20 in attribute colours, else damage', () => {
    expect(roleColor(settings, die(20, { role: 'free' }))).toBe('#111111')
    expect(roleColor(settings, die(6, { role: 'free' }))).toBe('#444444')
    expect(roleColor(settings, die(100, { role: 'free' }))).toBe('#444444')
  })
})
