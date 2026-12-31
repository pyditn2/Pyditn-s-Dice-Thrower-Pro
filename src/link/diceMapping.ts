/**
 * Maps the dice a roll from the link asks for onto the physical dice PDTP owns. Pure functions
 * with tests over all faces. A W100 is thrown as a tens die plus a W10; other sizes come from
 * the smallest owned die whose sides are a multiple of the wanted size.
 */
import type { DieSpec, DieType } from '@/engine/types'
import type { Settings } from '@/persistence/schema'
import type { LinkDie } from './protocol'

/** Physical dice PDTP owns; a W100 is thrown as a pair (tens die + W10). */
export const OWNED_SIDES = [4, 6, 8, 10, 12, 20] as const
export const PAIR_SIDES = 100
/** At most this many physical dice per throw; more are thrown one after another. */
export const MAX_PHYSICAL_DICE = 6

export type PhysicalDie =
  | { kind: 'single'; type: DieType; sides: number; wanted: number }
  | { kind: 'pair'; wanted: number }

/** The physical die(s) for a wanted size, or null when nothing owned fits (e.g. W7). */
export function physicalDieFor(wanted: number): PhysicalDie | null {
  if (!Number.isInteger(wanted) || wanted < 2 || wanted > PAIR_SIDES) return null
  if (wanted === PAIR_SIDES) return { kind: 'pair', wanted }
  if ((OWNED_SIDES as readonly number[]).includes(wanted)) {
    return { kind: 'single', type: `d${wanted}` as DieType, sides: wanted, wanted }
  }
  for (const sides of [...OWNED_SIDES, PAIR_SIDES]) {
    if (sides % wanted !== 0) continue
    return sides === PAIR_SIDES
      ? { kind: 'pair', wanted }
      : { kind: 'single', type: `d${sides}` as DieType, sides, wanted }
  }
  return null
}

/** Physical sides of a planned die (100 for the W100 pair). */
export function physicalSides(die: PhysicalDie): number {
  return die.kind === 'pair' ? PAIR_SIDES : die.sides
}

/** Number of physical dice a planned die needs (a W100 is never split). */
export function physicalCount(die: PhysicalDie): number {
  return die.kind === 'pair' ? 2 : 1
}

/**
 * Maps the face(s) a physical die shows to the wanted value: ceil(face / (sides / wanted)).
 * `faces` is [face] for a single die and [tens, ones] for the W100 pair, whose face is
 * tens + ones (1…100).
 */
export function mapFace(die: PhysicalDie, faces: number[]): number {
  const face = die.kind === 'pair' ? (faces[0] ?? 0) + (faces[1] ?? 0) : (faces[0] ?? 0)
  const sides = physicalSides(die)
  const value = Math.ceil(face / (sides / die.wanted))
  return Math.min(die.wanted, Math.max(1, value))
}

export interface PlannedDie {
  die: LinkDie
  physical: PhysicalDie
  color: string
}

export interface ThrowSegment {
  dice: PlannedDie[]
  physicalCount: number
}

export interface ThrowPlan {
  segments: ThrowSegment[]
}

export type PlanResult = { ok: true; plan: ThrowPlan } | { ok: false; error: string }

/** Plans the throws for a roll: at most 6 physical dice each, a W100 never split. */
export function planThrows(dice: LinkDie[], colorFor: (die: LinkDie) => string): PlanResult {
  const segments: ThrowSegment[] = []
  let current: ThrowSegment = { dice: [], physicalCount: 0 }
  for (const die of dice) {
    const physical = physicalDieFor(die.sides)
    if (!physical) {
      return {
        ok: false,
        error: `W${die.sides} kann mit den vorhandenen Würfeln nicht gewürfelt werden.`,
      }
    }
    const count = physicalCount(physical)
    if (current.physicalCount + count > MAX_PHYSICAL_DICE && current.dice.length > 0) {
      segments.push(current)
      current = { dice: [], physicalCount: 0 }
    }
    current.dice.push({ die, physical, color: colorFor(die) })
    current.physicalCount += count
  }
  if (current.dice.length > 0) segments.push(current)
  return { ok: true, plan: { segments } }
}

/** The engine specs of a segment, in order (a pair is tens die first, then the W10). */
export function segmentSpecs(segment: ThrowSegment): DieSpec[] {
  return segment.dice.flatMap((planned) =>
    planned.physical.kind === 'pair'
      ? [
          { type: 'd10tens' as DieType, color: planned.color },
          { type: 'd10' as DieType, color: planned.color },
        ]
      : [{ type: planned.physical.type, color: planned.color }],
  )
}

/** Maps the faces of one thrown segment to the wanted values, in dice order. */
export function mapSegmentFaces(segment: ThrowSegment, faces: number[]): number[] {
  const values: number[] = []
  let index = 0
  for (const planned of segment.dice) {
    const count = physicalCount(planned.physical)
    values.push(mapFace(planned.physical, faces.slice(index, index + count)))
    index += count
  }
  return values
}

/** Captions of a segment's physical dice, for the panel: two for a W100 pair. */
export function segmentLabels(segment: ThrowSegment): string[] {
  return segment.dice.flatMap(({ die, physical }) =>
    physical.kind === 'pair' ? [`${die.label} · Zehner`, `${die.label} · Einer`] : [die.label],
  )
}

/** Dice colour by role: attribute like a talent check, combat, damage, free like Freies Würfeln. */
export function roleColor(settings: Settings, die: LinkDie): string {
  const colors = settings.diceColors
  switch (die.role) {
    case 'attribute':
      return settings.talentDiceInAttributeColors && die.attribute
        ? colors.attribute[die.attribute]
        : colors.talent
    case 'combat':
      return colors.combat
    case 'damage':
      return colors.damage
    case 'free':
      // Like FreeRollView: a W20 in the attribute colours (MU), everything else damage-coloured.
      return die.sides === 20 ? colors.attribute.MU : colors.damage
  }
}
