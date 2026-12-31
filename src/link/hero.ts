/**
 * The linked hero: a normal character with a fixed id made from server and hero key, merged
 * field by field with the last server values (untouched follows, touched stays), plus the
 * change detection that decides when the character is sent back. Pure functions, tested.
 */
import { ATTRIBUTE_IDS } from '@/domain/attributes'
import { createCharacter, type Character, type Weapon } from '@/domain/character'
import { TALENTS } from '@/domain/talents'
import { asString, isObject, normalizeCharacter } from '@/persistence/schema'

/** Fixed character id for a linked hero, made from the server and the hero key. */
export function heroCharacterId(server: string, key: string): string {
  return `session-helper:${encodeURIComponent(server)}:${key}`
}

function effectiveAt(weapon: Weapon): number {
  return weapon.at + weapon.atBonus
}

function effectivePa(weapon: Weapon): number {
  return weapon.pa + weapon.paBonus
}

function sameDamage(a: Weapon['damage'], b: Weapon['damage']): boolean {
  return a.count === b.count && a.sides === b.sides && a.modifier === b.modifier
}

/** The synced fields of a weapon (everything but notes and the AT/PA bonuses). */
function weaponSyncedEqual(a: Weapon, b: Weapon): boolean {
  return (
    a.name === b.name &&
    a.type === b.type &&
    effectiveAt(a) === effectiveAt(b) &&
    effectivePa(a) === effectivePa(b) &&
    sameDamage(a.damage, b.damage)
  )
}

export interface MergeOptions {
  /** The reset counter went up: take the server's values for all synced fields. */
  forceRemote?: boolean
}

/**
 * Merges new server values into the local hero. `base` holds the last server values.
 * Synced fields follow the three-way rule (untouched: local === base, follows remote;
 * touched: stays local): name, species, each attribute, each talent, and each weapon's
 * name, type, at, pa (bonuses count towards the value) and damage. Culture, profession,
 * notes and the AT/PA bonuses belong to PDTP and are kept.
 *
 * Weapons go by id. A weapon added here with the same name and type as one coming from the
 * server gives way to it; one deleted here comes back. A weapon the server deleted follows
 * when untouched and stays when touched.
 */
export function mergeHero(
  local: Character,
  base: Character,
  remote: Character,
  options: MergeOptions = {},
): Character {
  const force = options.forceRemote === true
  const merged = createCharacter(local.id)
  const pick = <T>(localValue: T, baseValue: T, remoteValue: T): T =>
    force || localValue === baseValue ? remoteValue : localValue

  merged.info = {
    name: pick(local.info.name, base.info.name, remote.info.name),
    species: pick(local.info.species, base.info.species, remote.info.species),
    culture: local.info.culture,
    profession: local.info.profession,
  }
  for (const attribute of ATTRIBUTE_IDS) {
    merged.attributes[attribute] = pick(
      local.attributes[attribute],
      base.attributes[attribute],
      remote.attributes[attribute],
    )
  }
  for (const talent of TALENTS) {
    merged.talents[talent.id] = pick(
      local.talents[talent.id] ?? 0,
      base.talents[talent.id] ?? 0,
      remote.talents[talent.id] ?? 0,
    )
  }
  merged.weapons = mergeWeapons(local.weapons, base.weapons, remote.weapons, force)
  return merged
}

function mergeWeapon(
  local: Weapon,
  base: Weapon | undefined,
  remote: Weapon,
  force: boolean,
): Weapon {
  const pick = <T>(localValue: T, baseValue: T | undefined, remoteValue: T): T =>
    force || localValue === baseValue ? remoteValue : localValue
  // AT and PA are merged as the effective values (with bonus), the bonus itself stays local.
  const at = pick(effectiveAt(local), base ? effectiveAt(base) : undefined, effectiveAt(remote))
  const pa = pick(effectivePa(local), base ? effectivePa(base) : undefined, effectivePa(remote))
  return {
    id: remote.id,
    name: pick(local.name, base?.name, remote.name),
    type: pick(local.type, base?.type, remote.type),
    notes: local.notes,
    at: at - local.atBonus,
    pa: pa - local.paBonus,
    atBonus: local.atBonus,
    paBonus: local.paBonus,
    // One value: mixing dice from one side with the modifier of the other fits neither.
    damage: {
      ...(force || (base && sameDamage(local.damage, base.damage)) ? remote.damage : local.damage),
    },
  }
}

function mergeWeapons(local: Weapon[], base: Weapon[], remote: Weapon[], force: boolean): Weapon[] {
  const baseById = new Map(base.map((w) => [w.id, w]))
  const localById = new Map(local.map((w) => [w.id, w]))
  const result: Weapon[] = []
  const usedLocal = new Set<string>()

  // A weapon of the server that is new here replaces the user's own one with the same name and
  // type: one added here, or one renamed here (the server took the new name as a new weapon and
  // still has the old one, which then comes back below).
  const replaced = new Map<string, Weapon>()
  for (const remoteWeapon of remote) {
    if (localById.has(remoteWeapon.id)) continue
    const own = local.find((w) => {
      const before = baseById.get(w.id)
      const isOwn = !before || before.name !== w.name || before.type !== w.type
      return (
        isOwn &&
        !usedLocal.has(w.id) &&
        w.name === remoteWeapon.name &&
        w.type === remoteWeapon.type
      )
    })
    if (!own) continue
    usedLocal.add(own.id)
    replaced.set(remoteWeapon.id, own)
  }

  for (const remoteWeapon of remote) {
    const localWeapon = localById.get(remoteWeapon.id)
    if (localWeapon && !usedLocal.has(localWeapon.id)) {
      usedLocal.add(localWeapon.id)
      result.push(mergeWeapon(localWeapon, baseById.get(remoteWeapon.id), remoteWeapon, force))
      continue
    }
    const givingWay = replaced.get(remoteWeapon.id)
    if (givingWay) {
      // The server's weapon takes its place; the PDTP-owned fields move over.
      result.push({
        ...remoteWeapon,
        damage: { ...remoteWeapon.damage },
        notes: givingWay.notes,
        // The server only knows the values with bonus.
        at: effectiveAt(remoteWeapon) - givingWay.atBonus,
        pa: effectivePa(remoteWeapon) - givingWay.paBonus,
        atBonus: givingWay.atBonus,
        paBonus: givingWay.paBonus,
      })
      continue
    }
    // Deleted here comes back, or it is new on the server: take the server's weapon.
    result.push({ ...remoteWeapon, damage: { ...remoteWeapon.damage } })
  }

  for (const localWeapon of local) {
    if (usedLocal.has(localWeapon.id)) continue
    if (!baseById.has(localWeapon.id)) {
      // Added here, unknown to the server: stays (and is proposed there).
      result.push(localWeapon)
      continue
    }
    // The server deleted it: on reset the server's list wins; otherwise untouched follows
    // (removed) and touched stays.
    if (force) continue
    const baseWeapon = baseById.get(localWeapon.id)!
    if (!weaponSyncedEqual(localWeapon, baseWeapon)) result.push(localWeapon)
  }
  return result
}

/** Whether the local hero differs from the last server values in any synced field. */
export function heroDiffers(local: Character, base: Character): boolean {
  if (local.info.name !== base.info.name || local.info.species !== base.info.species) return true
  for (const attribute of ATTRIBUTE_IDS) {
    if (local.attributes[attribute] !== base.attributes[attribute]) return true
  }
  for (const talent of TALENTS) {
    if ((local.talents[talent.id] ?? 0) !== (base.talents[talent.id] ?? 0)) return true
  }
  const baseById = new Map(base.weapons.map((w) => [w.id, w]))
  const localIds = new Set(local.weapons.map((w) => w.id))
  for (const weapon of local.weapons) {
    const baseWeapon = baseById.get(weapon.id)
    if (!baseWeapon || !weaponSyncedEqual(weapon, baseWeapon)) return true
  }
  for (const weapon of base.weapons) {
    if (!localIds.has(weapon.id)) return true
  }
  return false
}

/** Copies a character's values into an existing (reactive) character, keeping its id. */
export function applyCharacter(target: Character, source: Character): void {
  target.info = { ...source.info }
  for (const attribute of ATTRIBUTE_IDS) target.attributes[attribute] = source.attributes[attribute]
  for (const talent of TALENTS) target.talents[talent.id] = source.talents[talent.id] ?? 0
  target.weapons = source.weapons.map((w) => ({ ...w, damage: { ...w.damage } }))
}

// --- the last server values, kept next to the characters -------------------------------------------

export const HERO_STORAGE_KEY = 'pdtp:session-helper'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface StoredHero {
  rev: string
  /** The last server values; its id is the character id the server knows. */
  base: Character
}

interface HeroStorageFile {
  version: number
  heroes: Record<string, StoredHero>
}

export function loadHeroes(storage: StorageLike): Record<string, StoredHero> {
  try {
    const raw = storage.getItem(HERO_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!isObject(parsed) || !isObject(parsed.heroes)) return {}
    const heroes: Record<string, StoredHero> = {}
    for (const [id, value] of Object.entries(parsed.heroes)) {
      if (!isObject(value)) continue
      const rev = asString(value.rev)
      if (!rev) continue
      heroes[id] = { rev, base: normalizeCharacter(value.base) }
    }
    return heroes
  } catch {
    return {}
  }
}

export function saveHero(storage: StorageLike, id: string, stored: StoredHero): void {
  const heroes = loadHeroes(storage)
  heroes[id] = stored
  const file: HeroStorageFile = { version: 1, heroes }
  try {
    storage.setItem(HERO_STORAGE_KEY, JSON.stringify(file))
  } catch {
    // Full or private mode: the values simply do not survive a reload.
  }
}

export function removeHero(storage: StorageLike, id: string): void {
  const heroes = loadHeroes(storage)
  if (!(id in heroes)) return
  delete heroes[id]
  const file: HeroStorageFile = { version: 1, heroes }
  try {
    storage.setItem(HERO_STORAGE_KEY, JSON.stringify(file))
  } catch {
    // Ignore.
  }
}
