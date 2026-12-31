import { describe, expect, it } from 'vitest'

import { createCharacter, createWeapon, type Character, type Weapon } from '@/domain/character'
import {
  applyCharacter,
  heroCharacterId,
  heroDiffers,
  HERO_STORAGE_KEY,
  loadHeroes,
  mergeHero,
  removeHero,
  saveHero,
  type StorageLike,
} from '../hero'

function makeCharacter(id: string, patch: (c: Character) => void = () => {}): Character {
  const character = createCharacter(id)
  patch(character)
  return character
}

function makeWeapon(id: string, patch: Partial<Weapon> = {}): Weapon {
  return { ...createWeapon(id), ...patch, damage: { ...createWeapon(id).damage, ...patch.damage } }
}

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  }
}

describe('heroCharacterId', () => {
  it('is fixed and made from server and key', () => {
    expect(heroCharacterId('http://localhost:1440', 'key1')).toBe(
      'session-helper:http%3A%2F%2Flocalhost%3A1440:key1',
    )
    expect(heroCharacterId('http://localhost:1440', 'key1')).toBe(
      heroCharacterId('http://localhost:1440', 'key1'),
    )
    expect(heroCharacterId('http://localhost:1440', 'key1')).not.toBe(
      heroCharacterId('http://localhost:1440', 'key2'),
    )
    expect(heroCharacterId('http://localhost:1440', 'key1')).not.toBe(
      heroCharacterId('http://other:1440', 'key1'),
    )
  })
})

describe('mergeHero', () => {
  it('lets untouched fields follow the server and keeps touched ones', () => {
    const base = makeCharacter('b', (c) => {
      c.info.name = 'Alt'
      c.attributes.MU = 10
      c.talents.klettern = 3
    })
    const remote = makeCharacter('r', (c) => {
      c.info.name = 'Neu'
      c.attributes.MU = 12
      c.talents.klettern = 5
    })
    const local = makeCharacter('l', (c) => {
      c.info.name = 'Alt'
      c.attributes.MU = 11 // touched
      c.talents.klettern = 3
    })

    const merged = mergeHero(local, base, remote)

    expect(merged.id).toBe('l')
    expect(merged.info.name).toBe('Neu') // untouched → follows
    expect(merged.attributes.MU).toBe(11) // touched → stays
    expect(merged.talents.klettern).toBe(5) // untouched → follows
  })

  it('keeps culture, profession and notes local', () => {
    const base = makeCharacter('b', (c) => {
      c.info.culture = 'Alt'
      c.weapons = [makeWeapon('w1', { notes: 'alt' })]
    })
    const remote = makeCharacter('r', (c) => {
      c.info.culture = 'Neu'
      c.info.profession = 'Neu'
      c.weapons = [makeWeapon('w1', { notes: 'neu' })]
    })
    const local = makeCharacter('l', (c) => {
      c.info.culture = 'Mine'
      c.info.profession = 'Mine'
      c.weapons = [makeWeapon('w1', { notes: 'mine' })]
    })

    const merged = mergeHero(local, base, remote)

    expect(merged.info.culture).toBe('Mine')
    expect(merged.info.profession).toBe('Mine')
    expect(merged.weapons[0]!.notes).toBe('mine')
  })

  it('merges at and pa as effective values and keeps the bonuses local', () => {
    const base = makeCharacter('b', (c) => {
      c.weapons = [makeWeapon('w1', { at: 10, pa: 8, atBonus: 0, paBonus: 0 })]
    })
    const remote = makeCharacter('r', (c) => {
      c.weapons = [makeWeapon('w1', { at: 12, pa: 9, atBonus: 0, paBonus: 0 })]
    })

    // Untouched: follows the server, bonus stays.
    const untouched = makeCharacter('l', (c) => {
      c.weapons = [makeWeapon('w1', { at: 10, pa: 8, atBonus: 2, paBonus: 1 })]
    })
    // effective local (12/9) equals effective remote, but differs from base → touched.
    const mergedTouched = mergeHero(untouched, base, remote)
    expect(mergedTouched.weapons[0]).toMatchObject({ at: 10, pa: 8, atBonus: 2, paBonus: 1 })

    // Really untouched (same effective values as base): follows the server.
    const reallyUntouched = makeCharacter('l', (c) => {
      c.weapons = [makeWeapon('w1', { at: 10, pa: 8, atBonus: 0, paBonus: 0 })]
    })
    const mergedFollows = mergeHero(reallyUntouched, base, remote)
    expect(mergedFollows.weapons[0]).toMatchObject({ at: 12, pa: 9, atBonus: 0, paBonus: 0 })
  })

  it('keeps a touched damage as a whole', () => {
    const base = makeCharacter('b', (c) => {
      c.weapons = [makeWeapon('w1', { damage: { count: 1, sides: 6, modifier: 0 } })]
    })
    const remote = makeCharacter('r', (c) => {
      c.weapons = [makeWeapon('w1', { damage: { count: 2, sides: 6, modifier: 3 } })]
    })
    const local = makeCharacter('l', (c) => {
      c.weapons = [makeWeapon('w1', { damage: { count: 1, sides: 6, modifier: 1 } })]
    })

    const merged = mergeHero(local, base, remote)

    expect(merged.weapons[0]!.damage).toEqual({ count: 1, sides: 6, modifier: 1 })
  })

  it('lets a user-added weapon with the same name and type give way to the server one', () => {
    const base = makeCharacter('b')
    const remote = makeCharacter('r', (c) => {
      c.weapons = [makeWeapon('srv-1', { name: 'Schwert', type: 'Nahkampf', at: 11 })]
    })
    const local = makeCharacter('l', (c) => {
      c.weapons = [
        makeWeapon('local-1', {
          name: 'Schwert',
          type: 'Nahkampf',
          notes: 'meins',
          atBonus: 1,
          paBonus: 2,
        }),
      ]
    })

    const merged = mergeHero(local, base, remote)

    expect(merged.weapons).toHaveLength(1)
    expect(merged.weapons[0]).toMatchObject({
      id: 'srv-1',
      name: 'Schwert',
      at: 10,
      notes: 'meins',
      atBonus: 1,
      paBonus: 2,
    })
    // The bonus is part of the server's value: nothing is left to propose.
    expect(heroDiffers(merged, remote)).toBe(false)
  })

  it('settles after the server took a weapon renamed here as a new one', () => {
    const base = makeCharacter('b', (c) => {
      c.weapons = [makeWeapon('srv-1', { name: 'Schwert', type: 'Schwerter' })]
    })
    const local = makeCharacter('l', (c) => {
      c.weapons = [makeWeapon('srv-1', { name: 'Siebenstreich', type: 'Schwerter' })]
    })
    const remote = makeCharacter('r', (c) => {
      c.weapons = [
        makeWeapon('srv-1', { name: 'Schwert', type: 'Schwerter' }),
        makeWeapon('srv-2', { name: 'Siebenstreich', type: 'Schwerter' }),
      ]
    })

    const merged = mergeHero(local, base, remote)

    expect(merged.weapons.map((w) => [w.id, w.name])).toEqual([
      ['srv-1', 'Schwert'],
      ['srv-2', 'Siebenstreich'],
    ])
    expect(heroDiffers(merged, remote)).toBe(false)
  })

  it('brings back a weapon deleted here', () => {
    const base = makeCharacter('b', (c) => {
      c.weapons = [makeWeapon('w1', { name: 'Schwert' })]
    })
    const remote = makeCharacter('r', (c) => {
      c.weapons = [makeWeapon('w1', { name: 'Schwert' })]
    })
    const local = makeCharacter('l') // deleted here

    const merged = mergeHero(local, base, remote)

    expect(merged.weapons.map((w) => w.id)).toEqual(['w1'])
  })

  it('removes a server-deleted weapon when untouched, keeps it when touched', () => {
    const base = makeCharacter('b', (c) => {
      c.weapons = [makeWeapon('w1', { at: 10 })]
    })
    const remote = makeCharacter('r') // server deleted it

    const untouched = makeCharacter('l', (c) => {
      c.weapons = [makeWeapon('w1', { at: 10 })]
    })
    expect(mergeHero(untouched, base, remote).weapons).toHaveLength(0)

    const touched = makeCharacter('l', (c) => {
      c.weapons = [makeWeapon('w1', { at: 11 })]
    })
    expect(mergeHero(touched, base, remote).weapons.map((w) => w.id)).toEqual(['w1'])
  })

  it('keeps weapons added here', () => {
    const base = makeCharacter('b')
    const remote = makeCharacter('r')
    const local = makeCharacter('l', (c) => {
      c.weapons = [makeWeapon('local-1', { name: 'Eigen' })]
    })

    const merged = mergeHero(local, base, remote)

    expect(merged.weapons.map((w) => w.id)).toEqual(['local-1'])
  })

  it('takes the server values for all synced fields on reset, keeping PDTP-owned ones', () => {
    const base = makeCharacter('b', (c) => {
      c.info.name = 'Alt'
      c.attributes.MU = 10
      c.weapons = [makeWeapon('w1', { at: 10 })]
    })
    const remote = makeCharacter('r', (c) => {
      c.info.name = 'Neu'
      c.info.culture = 'Serverkultur'
      c.attributes.MU = 14
      c.weapons = [makeWeapon('w1', { at: 15 })]
    })
    const local = makeCharacter('l', (c) => {
      c.info.name = 'Mein Name' // touched
      c.info.culture = 'Mine'
      c.attributes.MU = 11 // touched
      c.weapons = [makeWeapon('w1', { at: 11 }), makeWeapon('local-1', { name: 'Eigen' })]
    })

    const merged = mergeHero(local, base, remote, { forceRemote: true })

    expect(merged.info.name).toBe('Neu')
    expect(merged.attributes.MU).toBe(14)
    expect(merged.info.culture).toBe('Mine') // PDTP-owned
    expect(merged.weapons.map((w) => w.id).sort()).toEqual(['local-1', 'w1'])
    expect(merged.weapons.find((w) => w.id === 'w1')!.at).toBe(15)
  })
})

describe('heroDiffers', () => {
  const base = makeCharacter('b', (c) => {
    c.info.name = 'Held'
    c.attributes.MU = 10
    c.weapons = [makeWeapon('w1', { at: 10, damage: { count: 1, sides: 6, modifier: 0 } })]
  })

  it('is false for equal synced fields', () => {
    const local = makeCharacter('l', (c) => {
      c.info.name = 'Held'
      c.attributes.MU = 10
      c.weapons = [makeWeapon('w1', { at: 10, damage: { count: 1, sides: 6, modifier: 0 } })]
    })
    expect(heroDiffers(local, base)).toBe(false)
  })

  it('is true for a changed attribute, name or talent', () => {
    const attribute = makeCharacter('l', (c) => {
      c.info.name = 'Held'
      c.attributes.MU = 11
      c.weapons = [makeWeapon('w1', { at: 10 })]
    })
    expect(heroDiffers(attribute, base)).toBe(true)

    const name = makeCharacter('l', (c) => {
      c.info.name = 'Anderer'
      c.attributes.MU = 10
      c.weapons = [makeWeapon('w1', { at: 10 })]
    })
    expect(heroDiffers(name, base)).toBe(true)
  })

  it('counts an AT bonus as a change of the value', () => {
    const local = makeCharacter('l', (c) => {
      c.info.name = 'Held'
      c.attributes.MU = 10
      c.weapons = [makeWeapon('w1', { at: 10, atBonus: 1 })]
    })
    expect(heroDiffers(local, base)).toBe(true)
  })

  it('ignores culture, profession and notes', () => {
    const local = makeCharacter('l', (c) => {
      c.info.name = 'Held'
      c.info.culture = 'Mine'
      c.info.profession = 'Mine'
      c.attributes.MU = 10
      c.weapons = [makeWeapon('w1', { at: 10, notes: 'mine' })]
    })
    expect(heroDiffers(local, base)).toBe(false)
  })

  it('is true when a weapon was added or removed', () => {
    const added = makeCharacter('l', (c) => {
      c.info.name = 'Held'
      c.attributes.MU = 10
      c.weapons = [makeWeapon('w1', { at: 10 }), makeWeapon('w2', { name: 'Neu' })]
    })
    expect(heroDiffers(added, base)).toBe(true)

    const removed = makeCharacter('l', (c) => {
      c.info.name = 'Held'
      c.attributes.MU = 10
    })
    expect(heroDiffers(removed, base)).toBe(true)
  })
})

describe('applyCharacter', () => {
  it('copies the values into an existing character, keeping its id', () => {
    const target = makeCharacter('fixed-id', (c) => {
      c.info.name = 'Alt'
    })
    const source = makeCharacter('other-id', (c) => {
      c.info.name = 'Neu'
      c.attributes.KK = 13
      c.weapons = [makeWeapon('w1', { name: 'Schwert' })]
    })

    applyCharacter(target, source)

    expect(target.id).toBe('fixed-id')
    expect(target.info.name).toBe('Neu')
    expect(target.attributes.KK).toBe(13)
    expect(target.weapons[0]!.name).toBe('Schwert')
  })
})

describe('hero storage', () => {
  it('round-trips the last server values', () => {
    const storage = memoryStorage()
    const base = makeCharacter('server-id', (c) => {
      c.info.name = 'Held'
    })
    saveHero(storage, 'session-helper:x:key1', { rev: 'r1', base })

    const loaded = loadHeroes(storage)
    expect(Object.keys(loaded)).toEqual(['session-helper:x:key1'])
    expect(loaded['session-helper:x:key1']!.rev).toBe('r1')
    expect(loaded['session-helper:x:key1']!.base.info.name).toBe('Held')
    expect(storage.map.get(HERO_STORAGE_KEY)).toContain('server-id')
  })

  it('survives garbage and skips broken entries', () => {
    const storage = memoryStorage()
    storage.map.set(HERO_STORAGE_KEY, 'not json')
    expect(loadHeroes(storage)).toEqual({})

    storage.map.set(
      HERO_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        heroes: { good: { rev: 'r', base: { id: 'b' } }, bad: { base: 1 }, worse: 42 },
      }),
    )
    const loaded = loadHeroes(storage)
    expect(Object.keys(loaded)).toEqual(['good'])
  })

  it('removes a hero', () => {
    const storage = memoryStorage()
    saveHero(storage, 'a', { rev: 'r', base: makeCharacter('b') })
    saveHero(storage, 'b', { rev: 'r', base: makeCharacter('b') })
    removeHero(storage, 'a')
    expect(Object.keys(loadHeroes(storage))).toEqual(['b'])
  })
})
