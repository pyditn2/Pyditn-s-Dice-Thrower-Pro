/**
 * Types and validators for everything the Session Helper's server sends. Checked field by
 * field, like persistence/schema.ts does for files: nothing throws, bad fields fall back or
 * get dropped. Nothing from the network is ever used as HTML or as a link.
 */
import { isAttributeId, type AttributeId } from '@/domain/attributes'
import type { Character } from '@/domain/character'
import { asInt, asString, isObject, normalizeCharacter } from '@/persistence/schema'

export const LINK_ROLES = ['attribute', 'combat', 'damage', 'free'] as const
export type LinkRole = (typeof LINK_ROLES)[number]

export const OUTCOME_TONES = ['good', 'bad', 'neutral'] as const
export type OutcomeTone = (typeof OUTCOME_TONES)[number]

/** Texts from the server are cut to this many characters. */
export const TEXT_LIMIT = 80
export const MAX_DICE = 24
export const MIN_SIDES = 2
export const MAX_SIDES = 100

export interface LinkDie {
  sides: number
  label: string
  role: LinkRole
  /** Set only for role 'attribute'. */
  attribute: AttributeId | null
}

export interface LinkRoll {
  id: string
  title: string
  subtitle: string
  dice: LinkDie[]
}

export interface LinkOutcome {
  rollId: string
  text: string
  tone: OutcomeTone
}

export interface LinkHero {
  rev: string
  key: string
  /** Null when the hero's revision matches the one PDTP last saw. */
  character: Character | null
}

export interface LinkSnapshot {
  version: number
  roll: LinkRoll | null
  outcome: LinkOutcome | null
  reset: number
  hero: LinkHero | null
  /** The server takes rolls made here on the user's own account (older ones don't). */
  throws: boolean
  /** Missing on legacy servers. Null when there is no suitable destination. */
  table?: { id: number; name: string; status: string } | null
}

/** Dice the user threw here, without the Session Helper asking for them. */
export interface OwnThrow {
  session_id?: number
  kind: 'attribute' | 'talent' | 'attack' | 'damage' | 'critical' | 'free'
  values: number[]
  /** On the check; for damage on the TP. */
  modifier?: number
  attribute?: AttributeId
  talent?: string
  weapon?: string
  /** Id of the attack this damage belongs to. */
  attack?: string
  /** Sides per die, for free rolls. */
  sides?: number[]
}

/** What became of an own throw at the table. */
export interface ThrowAnswer {
  shown: boolean
  text: string
  tone: OutcomeTone
}

export interface ConnectAnswer {
  token: string
  user: string
  server: string
}

function cut(text: string): string {
  return text.length > TEXT_LIMIT ? text.slice(0, TEXT_LIMIT) : text
}

function oneOf<T extends string>(raw: string, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback
}

export function parseDie(raw: unknown): LinkDie | null {
  if (!isObject(raw)) return null
  const sides = asInt(raw.sides, 0)
  if (sides < MIN_SIDES || sides > MAX_SIDES) return null
  const role = oneOf(asString(raw.role), LINK_ROLES, 'free')
  const attribute = role === 'attribute' && isAttributeId(raw.attribute) ? raw.attribute : null
  return { sides, label: cut(asString(raw.label)), role, attribute }
}

export function parseRoll(raw: unknown): LinkRoll | null {
  if (!isObject(raw)) return null
  const id = asString(raw.id)
  if (!id || !Array.isArray(raw.dice)) return null
  const dice = raw.dice
    .slice(0, MAX_DICE)
    .map(parseDie)
    .filter((die): die is LinkDie => die !== null)
  if (dice.length === 0) return null
  return { id, title: cut(asString(raw.title)), subtitle: cut(asString(raw.subtitle)), dice }
}

export function parseOutcome(raw: unknown): LinkOutcome | null {
  if (!isObject(raw)) return null
  const rollId = asString(raw.roll_id)
  if (!rollId) return null
  return {
    rollId,
    text: cut(asString(raw.text)),
    tone: oneOf(asString(raw.tone), OUTCOME_TONES, 'neutral'),
  }
}

/** A whole events snapshot; null when anything load-bearing is broken. */
export function parseSnapshot(raw: unknown): LinkSnapshot | null {
  if (!isObject(raw)) return null
  const version = asInt(raw.version, -1)
  if (version < 0) return null

  let roll: LinkRoll | null = null
  if (raw.roll !== null && raw.roll !== undefined) {
    roll = parseRoll(raw.roll)
    if (!roll) return null
  }

  let outcome: LinkOutcome | null = null
  if (raw.outcome !== null && raw.outcome !== undefined) {
    outcome = parseOutcome(raw.outcome) // display only: a broken outcome becomes null
  }

  let hero: LinkHero | null = null
  if (raw.hero !== null && raw.hero !== undefined) {
    if (!isObject(raw.hero)) return null
    const rev = asString(raw.hero.rev)
    const key = asString(raw.hero.key)
    if (!rev || !key) return null
    const character =
      raw.hero.character === null || raw.hero.character === undefined
        ? null
        : normalizeCharacter(raw.hero.character)
    hero = { rev, key, character }
  }

  let table: LinkSnapshot['table']
  if ('table' in raw) {
    table = null
    if (isObject(raw.table)) {
      const id = asInt(raw.table.id, 0)
      const name = asString(raw.table.name)
      const status = asString(raw.table.status)
      if (id > 0 && name && (status === 'running' || status === 'planned' || status === 'paused'))
        table = { id, name, status }
    }
  }

  return {
    table,
    version,
    roll,
    outcome,
    reset: Math.max(0, asInt(raw.reset, 0)),
    hero,
    throws: raw.throws === true,
  }
}

export function parseThrowAnswer(raw: unknown): ThrowAnswer | null {
  if (!isObject(raw) || typeof raw.shown !== 'boolean') return null
  return {
    shown: raw.shown,
    text: cut(asString(raw.text)),
    tone: oneOf(asString(raw.tone), OUTCOME_TONES, 'neutral'),
  }
}

export function parseConnectAnswer(raw: unknown): ConnectAnswer | null {
  if (!isObject(raw)) return null
  const token = asString(raw.token)
  if (!token) return null
  return { token, user: asString(raw.user), server: asString(raw.server) }
}

/** The German sentence of an error answer, if the server sent one. */
export function errorDetail(raw: unknown): string | null {
  return isObject(raw) && typeof raw.detail === 'string' && raw.detail ? raw.detail : null
}

/** Pairing codes: 8 characters, no easily confused ones. */
export const PAIRING_CODE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/

/** Normalizes a server address to its origin; null when it is not http(s). */
export function normalizeServer(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}
