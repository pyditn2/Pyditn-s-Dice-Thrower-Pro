import { describe, expect, it } from 'vitest'

import {
  errorDetail,
  normalizeServer,
  PAIRING_CODE,
  parseConnectAnswer,
  parseSnapshot,
  TEXT_LIMIT,
} from '../protocol'

const validSnapshot = {
  version: 3,
  roll: {
    id: 'r1',
    title: 'Klettern',
    subtitle: 'Testheld',
    dice: [
      { sides: 20, label: 'MU (14)', role: 'attribute', attribute: 'MU' },
      { sides: 6, label: 'W6', role: 'damage' },
    ],
  },
  outcome: { roll_id: 'r1', text: 'QS 2', tone: 'good' },
  reset: 0,
  hero: { rev: 'rev1', key: 'key1', character: null },
}

describe('parseSnapshot', () => {
  it('accepts a valid snapshot', () => {
    const snapshot = parseSnapshot(validSnapshot)
    expect(snapshot).not.toBeNull()
    expect(snapshot!.version).toBe(3)
    expect(snapshot!.roll!.dice).toHaveLength(2)
    expect(snapshot!.roll!.dice[0]).toEqual({
      sides: 20,
      label: 'MU (14)',
      role: 'attribute',
      attribute: 'MU',
    })
    expect(snapshot!.outcome).toEqual({ rollId: 'r1', text: 'QS 2', tone: 'good' })
    expect(snapshot!.hero).toEqual({ rev: 'rev1', key: 'key1', character: null })
  })

  it('rejects anything that is not a sound snapshot', () => {
    for (const raw of [
      null,
      42,
      'x',
      [],
      {},
      { version: 'abc' },
      { version: -1 },
      { ...validSnapshot, roll: { id: 'r1' } },
      { ...validSnapshot, roll: { id: '', dice: [{ sides: 6 }] } },
      { ...validSnapshot, roll: { id: 'r1', dice: [] } },
      { ...validSnapshot, roll: { id: 'r1', dice: [{ sides: 1 }, { sides: 101 }] } },
      { ...validSnapshot, hero: { rev: '', key: 'k' } },
      { ...validSnapshot, hero: { rev: 'r', key: '' } },
      { ...validSnapshot, hero: 42 },
    ]) {
      expect(parseSnapshot(raw)).toBeNull()
    }
  })

  it('drops broken dice but keeps the valid ones', () => {
    const snapshot = parseSnapshot({
      ...validSnapshot,
      roll: {
        id: 'r1',
        dice: [{ sides: 6 }, { sides: 0 }, 'x', { sides: 20, role: 'attribute', attribute: 'XX' }],
      },
    })
    expect(snapshot!.roll!.dice).toHaveLength(2)
    expect(snapshot!.roll!.dice[1]).toEqual({
      sides: 20,
      label: '',
      role: 'attribute',
      attribute: null,
    })
  })

  it('falls back field by field: role, tone, texts cut to 80 characters', () => {
    const long = 'x'.repeat(100)
    const snapshot = parseSnapshot({
      version: 1,
      roll: {
        id: 'r1',
        title: long,
        subtitle: long,
        dice: [{ sides: 6, label: long, role: 'nonsense' }],
      },
      outcome: { roll_id: 'r1', text: long, tone: 'nonsense' },
      reset: -5,
      hero: null,
    })
    expect(snapshot!.roll!.title).toHaveLength(TEXT_LIMIT)
    expect(snapshot!.roll!.dice[0]!.label).toHaveLength(TEXT_LIMIT)
    expect(snapshot!.roll!.dice[0]!.role).toBe('free')
    expect(snapshot!.outcome!.tone).toBe('neutral')
    expect(snapshot!.outcome!.text).toHaveLength(TEXT_LIMIT)
    expect(snapshot!.reset).toBe(0)
  })

  it('treats a broken outcome as none, but keeps the snapshot', () => {
    const snapshot = parseSnapshot({ ...validSnapshot, outcome: { text: 'ohne roll_id' } })
    expect(snapshot).not.toBeNull()
    expect(snapshot!.outcome).toBeNull()
  })

  it('normalizes the hero character field by field', () => {
    const snapshot = parseSnapshot({
      ...validSnapshot,
      hero: {
        rev: 'r',
        key: 'k',
        character: { id: 'c1', info: { name: 'Held' }, attributes: { MU: 99 } },
      },
    })
    expect(snapshot!.hero!.character!.id).toBe('c1')
    expect(snapshot!.hero!.character!.info.name).toBe('Held')
    // Out-of-range values are clamped by the normalizer, not trusted.
    expect(snapshot!.hero!.character!.attributes.MU).toBeLessThanOrEqual(20)
  })
})

describe('parseConnectAnswer', () => {
  it('reads token, user and server', () => {
    expect(parseConnectAnswer({ token: 't', user: 'u', server: 's' })).toEqual({
      token: 't',
      user: 'u',
      server: 's',
    })
  })

  it('rejects answers without a token', () => {
    expect(parseConnectAnswer({ user: 'u' })).toBeNull()
    expect(parseConnectAnswer(null)).toBeNull()
  })
})

describe('normalizeServer', () => {
  it('normalizes http(s) addresses to their origin', () => {
    expect(normalizeServer('http://localhost:1440/some/path?x=1')).toBe('http://localhost:1440')
    expect(normalizeServer('https://sh.example.com')).toBe('https://sh.example.com')
    expect(normalizeServer('  http://localhost:1440  ')).toBe('http://localhost:1440')
  })

  it('refuses anything that is not http(s)', () => {
    for (const raw of [
      'ftp://example.com',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'not a url',
      '',
      42,
      null,
    ]) {
      expect(normalizeServer(raw)).toBeNull()
    }
  })
})

describe('errorDetail', () => {
  it('reads the detail sentence when present', () => {
    expect(errorDetail({ detail: 'Code abgelaufen.' })).toBe('Code abgelaufen.')
    expect(errorDetail({ detail: '' })).toBeNull()
    expect(errorDetail({})).toBeNull()
    expect(errorDetail(null)).toBeNull()
  })
})

describe('PAIRING_CODE', () => {
  it('accepts 8 unambiguous characters', () => {
    expect(PAIRING_CODE.test('ABCD2345')).toBe(true)
  })

  it('rejects wrong lengths, lowercase and confusing characters', () => {
    for (const code of ['ABCD234', 'ABCD23455', 'abcd2345', 'ABCD2340', 'ABCD234O', 'ABCD234I']) {
      expect(PAIRING_CODE.test(code)).toBe(false)
    }
  })
})
