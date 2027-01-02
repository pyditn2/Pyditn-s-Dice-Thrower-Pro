import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { createCharacter, type Character } from '@/domain/character'
import { useCharacterStore } from '@/stores/characters'
import { useLinkStore } from '@/stores/link'
import { getInitialState } from '@/stores/persisted'

/** The dice engine without WebGL: a roll ends when the test (or finishNow) says so. */
const engine = vi.hoisted(() => {
  const state = {
    finish: null as null | (() => void),
    thrown: [] as unknown[][],
    frames: 0,
    roll(specs: unknown[]) {
      state.thrown.push(specs)
      return new Promise<number[]>((resolve) => {
        state.finish = () => {
          state.finish = null
          resolve(specs.map(() => 4))
        }
      })
    },
    finishNow: () => state.finish?.(),
  }
  return state
})

vi.mock('@/engine', async (original) => ({
  ...(await original<typeof import('@/engine')>()),
  getDiceEngine: () => Promise.resolve(engine),
}))
vi.mock('@/composables/useDiceEngine', () => ({
  useDiceEngine: () => ({
    finishNow: engine.finishNow,
    frames: () => engine.frames,
    // Rolling while a throw is open, like the real one.
    rolling: {
      get value() {
        return engine.finish !== null
      },
    },
  }),
  waitForEngineIdle: () => Promise.resolve(),
}))

const SERVER = 'https://helper.example'
type Waiting = {
  url: string
  auth: string
  answer: (body: unknown, status?: number) => void
}

let waiting: Waiting[]
let posts: { path: string; body: Record<string, unknown> }[]

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await vi.advanceTimersByTimeAsync(0)
  await nextTick()
}

function hero(climbing = 5): Character {
  const character = createCharacter('hero-3')
  character.info.name = 'Testheld'
  character.talents.klettern = climbing
  return character
}

function snapshot(version: number, patch: Record<string, unknown> = {}) {
  return { version, roll: null, outcome: null, reset: 0, hero: null, ...patch }
}

const ROLL = {
  id: 'r1',
  title: 'Klettern',
  subtitle: 'Testheld',
  dice: [{ sides: 20, label: 'MU (14)', role: 'attribute', attribute: 'MU' }],
}

async function answer(body: unknown, status = 200): Promise<void> {
  waiting.shift()!.answer(body, status)
  await settle()
}

async function connected(code = 'ABCD2345') {
  const link = useLinkStore()
  await link.connect({ server: SERVER, code })
  await settle()
  return link
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  sessionStorage.clear()
  // Loaded once per page, so the tests share it.
  getInitialState().characters.characters.length = 0
  setActivePinia(createPinia())
  waiting = []
  posts = []
  engine.finish = null
  engine.thrown = []
  let links = 0
  vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) => {
    const path = input.slice(input.indexOf('/api'))
    if (init.method === 'DELETE') return Promise.resolve(json({ status: 'ok' }))
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      if (path.endsWith('/connect')) {
        if (body.code === 'WRONG') return Promise.resolve(json({ detail: 'Code abgelaufen.' }, 404))
        links++
        return Promise.resolve(json({ token: `t${links}`, user: 'Kim', server: 'Helper' }))
      }
      posts.push({ path, body })
      return Promise.resolve(json({ status: 'ok' }))
    }
    return new Promise<Response>((resolve, reject) => {
      const auth = (init.headers as Record<string, string>).Authorization!
      waiting.push({ url: input, auth, answer: (body, status) => resolve(json(body, status)) })
      init.signal?.addEventListener('abort', () => {
        waiting = waiting.filter((w) => w.auth !== auth)
        reject(new DOMException('aborted', 'AbortError'))
      })
    })
  })
})

afterEach(async () => {
  await useLinkStore().disconnect()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('rolls', () => {
  it('shows every step of a roll and keeps the values when the snapshot comes first', async () => {
    const link = await connected()
    await answer(snapshot(1, { roll: ROLL }))
    expect(link.panel?.phase).toBe('rolling')
    let steps = 0
    const seen = () => void steps++
    const stop = link.$subscribe(seen, { deep: true })
    engine.finish!()
    await settle()
    stop()
    expect(link.panel?.phase).toBe('done')
    expect(link.panel?.values).toEqual([{ label: 'MU (14)', value: 4 }])
    expect(steps).toBeGreaterThan(0)
    expect(posts.map((p) => p.body)).toEqual([{ status: 'rolling' }, { values: [4] }])
    await answer(snapshot(2))
    expect(link.panel?.phase).toBe('done')
    await answer(snapshot(3, { outcome: { roll_id: 'r1', text: 'QS 2', tone: 'good' } }))
    expect(link.panel?.outcome?.text).toBe('QS 2')
  })

  it('does not throw a roll again when its panel was closed early', async () => {
    const link = await connected()
    await answer(snapshot(1, { roll: ROLL }))
    link.closePanel()
    await answer(snapshot(2, { roll: ROLL }))
    engine.finish!()
    await settle()
    expect(engine.thrown).toHaveLength(1)
    expect(posts[posts.length - 1]?.body).toEqual({ values: [4] })
  })

  it('closes the panel of a cancelled roll and reports nothing', async () => {
    const link = await connected()
    await answer(snapshot(1, { roll: ROLL }))
    await answer(snapshot(2))
    expect(link.panel).toBeNull()
    engine.finish!()
    await settle()
    expect(posts.map((p) => p.body)).toEqual([{ status: 'rolling' }])
  })

  it('finishes a roll without frames in a hidden window', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await connected()
    await answer(snapshot(1, { roll: ROLL }))
    await settle()
    expect(posts[posts.length - 1]?.body).toEqual({ values: [4] })
    hidden.mockRestore()
  })
})

describe('a window the browser stopped drawing', () => {
  it('finishes the roll after a while, but leaves a moving one alone', async () => {
    await connected()
    await answer(snapshot(1, { roll: ROLL }))
    for (let i = 0; i < 8; i++) {
      engine.frames += 30
      await vi.advanceTimersByTimeAsync(500)
    }
    expect(posts[posts.length - 1]?.body).toEqual({ status: 'rolling' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(posts[posts.length - 1]?.body).toEqual({ values: [4] })
  })
})

describe('hero', () => {
  const sent = () =>
    posts
      .filter((p) => p.path.endsWith('/character'))
      .map((p) => (p.body.character as Character).talents.klettern)

  async function withHero() {
    const link = await connected()
    await answer(snapshot(1, { hero: { rev: 'a', key: '3', character: hero() } }))
    await vi.advanceTimersByTimeAsync(2000)
    return { link, characters: useCharacterStore() }
  }

  it('sends every further change, and once more when nothing differs any longer', async () => {
    const { characters } = await withHero()
    expect(characters.active?.info.name).toBe('Testheld')
    expect(sent()).toEqual([])
    for (const value of [7, 8, 5]) {
      characters.setTalent('klettern', value)
      await vi.advanceTimersByTimeAsync(2000)
    }
    expect(sent()).toEqual([7, 8, 5])
    expect(posts[posts.length - 1]?.body.key).toBe('3')
  })

  it('goes back to the server values after a rejection, also without new values', async () => {
    const { characters } = await withHero()
    characters.setTalent('klettern', 9)
    await vi.advanceTimersByTimeAsync(2000)
    await answer(snapshot(2, { reset: 1, hero: { rev: 'a', key: '3', character: null } }))
    expect(characters.active?.talents.klettern).toBe(5)
  })

  it('proposes a change made while it was not connected', async () => {
    const { link, characters } = await withHero()
    await link.disconnect()
    characters.setTalent('klettern', 8)
    await vi.advanceTimersByTimeAsync(2000)
    expect(sent()).toEqual([])
    await link.connect({ server: SERVER, code: 'NEXT2345' })
    await settle()
    await answer(snapshot(1, { hero: { rev: 'a', key: '3', character: hero() } }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(characters.active?.talents.klettern).toBe(8)
    expect(sent()).toEqual([8])
  })

  it('keeps a deleted hero away but takes another one', async () => {
    const { characters } = await withHero()
    characters.remove(characters.activeCharacterId!)
    await nextTick()
    await answer(snapshot(2, { hero: { rev: 'b', key: '3', character: hero(6) } }))
    expect(characters.characters).toHaveLength(0)
    await answer(snapshot(3, { hero: { rev: 'c', key: '4', character: hero(7) } }))
    expect(characters.characters).toHaveLength(1)
  })
})

describe('connection', () => {
  it('keeps the new link when the old request is refused', async () => {
    const link = await connected()
    const old = waiting[0]!
    await link.connect({ server: SERVER, code: 'NEXT2345' })
    await settle()
    old.answer({ detail: 'beendet' }, 401)
    await settle()
    expect(link.state.status).toBe('connected')
    expect(waiting.map((w) => w.auth)).toEqual(['Bearer t2'])
  })

  it('keeps the old link when a new one fails', async () => {
    const link = await connected()
    await link.connect({ server: SERVER, code: 'WRONG' })
    await settle()
    expect(link.connectError).toBe('Code abgelaufen.')
    expect(link.state.status).toBe('connected')
    expect(waiting.map((w) => w.auth)).toEqual(['Bearer t1'])
  })
})

describe('own rolls for the table', () => {
  const throws = () => posts.filter((post) => post.path.endsWith('/throws'))

  async function withHero(patch: Record<string, unknown> = { throws: true }) {
    const link = await connected()
    await answer(snapshot(1, { hero: { rev: 'a', key: '3', character: hero() }, ...patch }))
    return link
  }

  it('shares checks of the linked hero only, and free rolls once switched on', async () => {
    const link = await withHero()
    expect(link.shares('checks', link.heroId)).toBe(true)
    expect(link.shares('checks', 'somebody')).toBe(false)
    expect(link.shares('checks', null)).toBe(false)
    expect(link.shares('freeRolls')).toBe(false)
  })

  it('sends nothing to a server that does not know own rolls', async () => {
    const link = await withHero({})
    expect(link.shares('checks', link.heroId)).toBe(false)
  })

  it('keeps stale and unavailable destinations private', async () => {
    const link = await withHero({
      throws: true,
      table: { id: 12, name: 'Furt', status: 'running' },
    })
    const target = link.destination()
    link.shareThrow({ kind: 'attribute', attribute: 'MU', values: [5] }, target)
    await settle()
    expect(throws()[0]!.body.session_id).toBe(12)
    link.table = { id: 15, name: 'Wald', status: 'running' }
    link.shareThrow({ kind: 'attribute', attribute: 'MU', values: [5] }, target)
    await settle()
    expect(throws()).toHaveLength(1)
    expect(link.tableNote?.shown).toBe(false)
    link.table = null
    expect(link.shares('checks', link.heroId)).toBe(false)
  })

  it('sends throws one after the other, with the hero and an id each', async () => {
    const link = await withHero()
    const attack = link.shareThrow({ kind: 'attack', weapon: 'w', values: [3] })
    link.shareThrow({ kind: 'damage', weapon: 'w', attack, values: [4] })
    await settle()
    expect(throws().map((post) => [post.body.kind, post.body.key])).toEqual([
      ['attack', '3'],
      ['damage', '3'],
    ])
    expect(throws()[0]!.body.id).toBe(attack)
    expect(throws()[1]!.body.id).not.toBe(attack)
  })

  it('forgets table and note when the link is cut', async () => {
    const link = await withHero()
    link.shareThrow({ kind: 'free', sides: [6], values: [3] })
    await settle()
    expect(link.tableNote).not.toBeNull()
    await link.disconnect()
    expect(link.tableNote).toBeNull()
    expect(link.takesThrows).toBe(false)
  })
})
