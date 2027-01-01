import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createCharacter } from '@/domain/character'
import { SessionLinkClient, type LinkStateInfo } from '../client'
import type { LinkSnapshot } from '../protocol'

interface RecordedCall {
  url: string
  init?: RequestInit
}

type Handler = (url: string, init?: RequestInit) => Promise<Response> | Response

function makeFetch(handler: Handler): { fetchFn: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    return handler(url, init)
  }) as typeof fetch
  return { fetchFn, calls }
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Lets chained microtasks (fetch, json, loop iterations) run. */
async function flush(times = 20): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & {
  map: Map<string, string>
} {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  }
}

const snapshot = (patch: Record<string, unknown> = {}): unknown => ({
  version: 1,
  roll: null,
  outcome: null,
  reset: 0,
  hero: null,
  ...patch,
})

interface Harness {
  client: SessionLinkClient
  calls: RecordedCall[]
  storage: ReturnType<typeof memoryStorage>
  snapshots: LinkSnapshot[]
  states: LinkStateInfo[]
}

function makeClient(handler: Handler, label = 'Test-PDTP'): Harness {
  const { fetchFn, calls } = makeFetch(handler)
  const storage = memoryStorage()
  const snapshots: LinkSnapshot[] = []
  const states: LinkStateInfo[] = []
  const client = new SessionLinkClient({
    hooks: {
      onSnapshot: (s) => snapshots.push(s),
      onState: (s) => states.push({ ...s }),
    },
    fetchFn,
    storage,
    label,
  })
  return { client, calls, storage, snapshots, states }
}

/** A handler that answers connect and holds every events request until the test resolves it. */
function connectAndHold(events: ReturnType<typeof deferred<Response>>[]): Handler {
  return (url) => {
    if (url.endsWith('/connect')) {
      return jsonResponse(200, { token: 'token-1', user: 'Alice', server: 'Mein Session Helper' })
    }
    if (url.includes('/events')) {
      const d = deferred<Response>()
      events.push(d)
      return d.promise
    }
    throw new Error(`Unerwarteter Request: ${url}`)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('connect', () => {
  it('posts code and label, stores the token and starts the events loop', async () => {
    const events: ReturnType<typeof deferred<Response>>[] = []
    const { client, calls, storage } = makeClient(connectAndHold(events))

    const error = await client.connect('http://localhost:1440', 'ABCD2345')

    expect(error).toBeNull()
    expect(client.info.status).toBe('connected')
    expect(client.info.serverName).toBe('Mein Session Helper')
    const connectCall = calls[0]!
    expect(connectCall.url).toBe('http://localhost:1440/api/dice-link/app/connect')
    expect(connectCall.init?.method).toBe('POST')
    expect(JSON.parse(String(connectCall.init?.body))).toEqual({
      code: 'ABCD2345',
      label: 'Test-PDTP',
    })
    expect((connectCall.init!.headers as Record<string, string>)['X-Requested-With']).toBe(
      'XMLHttpRequest',
    )
    expect(storage.map.get('pdtp:link')).toContain('token-1')

    // The events loop is running: exactly one request, with wait=25 and seen=0.
    expect(calls).toHaveLength(2)
    expect(calls[1]!.url).toBe(
      'http://localhost:1440/api/dice-link/app/events?seen=0&hero=&wait=25',
    )
    expect((calls[1]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer token-1')
  })

  it('refuses a server that is not http(s), without any request', async () => {
    const { client, calls } = makeClient(() => jsonResponse(200, {}))
    const error = await client.connect('ftp://example.com', 'ABCD2345')
    expect(error).toContain('http')
    expect(calls).toHaveLength(0)
    expect(client.info.status).toBe('idle')
  })

  it('returns the server detail on a bad code', async () => {
    const { client } = makeClient((url) => {
      if (url.endsWith('/connect')) return jsonResponse(404, { detail: 'Code abgelaufen.' })
      throw new Error(url)
    })
    const error = await client.connect('http://localhost:1440', 'ABCD2345')
    expect(error).toBe('Code abgelaufen.')
    expect(client.info.status).toBe('idle')
  })

  it('reports an unreachable server', async () => {
    const { client } = makeClient(() => Promise.reject(new Error('network')))
    const error = await client.connect('http://localhost:1440', 'ABCD2345')
    expect(error).toBe('Der Server ist nicht erreichbar.')
    expect(client.info.status).toBe('idle')
  })
})

describe('events loop', () => {
  it('runs one request at a time, the next right after the answer, and tracks seen/hero', async () => {
    const events: ReturnType<typeof deferred<Response>>[] = []
    const { client, calls, snapshots } = makeClient(connectAndHold(events))
    await client.connect('http://localhost:1440', 'ABCD2345')
    expect(events).toHaveLength(1)

    events[0]!.resolve(
      jsonResponse(200, snapshot({ version: 5, hero: { rev: 'r1', key: 'k1', character: null } })),
    )
    await flush()

    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]!.version).toBe(5)
    // The next request went out right after the answer, with the new seen and hero revision.
    expect(events).toHaveLength(2)
    expect(calls[2]!.url).toContain('seen=5')
    expect(calls[2]!.url).toContain('hero=r1')
    // Still only one in flight: nothing new until this one is answered.
    await flush()
    expect(events).toHaveLength(2)
  })

  it('retries network trouble after 1, 2, 5 and then every 10 s, state "unterbrochen"', async () => {
    let eventsCalls = 0
    const { client, states } = makeClient((url) => {
      if (url.endsWith('/connect')) {
        return jsonResponse(200, { token: 'token-1', user: 'A', server: 'S' })
      }
      eventsCalls++
      if (eventsCalls <= 5) return Promise.reject(new Error('network'))
      return new Promise<Response>(() => {}) // hold
    })
    await client.connect('http://localhost:1440', 'ABCD2345')
    await flush()
    expect(client.info.status).toBe('interrupted')
    expect(states.some((s) => s.status === 'interrupted')).toBe(true)

    const delays = [1000, 2000, 5000, 10000, 10000]
    let expected = 1 // connect + first events call already happened
    for (const delay of delays) {
      expected++
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(eventsCalls).toBe(expected - 1)
      await vi.advanceTimersByTimeAsync(1)
      await flush()
      expect(eventsCalls).toBe(expected)
    }
  })

  it('counts an invalid snapshot as trouble', async () => {
    let eventsCalls = 0
    const { client } = makeClient((url) => {
      if (url.endsWith('/connect')) {
        return jsonResponse(200, { token: 'token-1', user: 'A', server: 'S' })
      }
      eventsCalls++
      return jsonResponse(200, { nonsense: true })
    })
    await client.connect('http://localhost:1440', 'ABCD2345')
    await flush()
    expect(client.info.status).toBe('interrupted')
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
    expect(eventsCalls).toBe(2)
  })

  it('ends the link for good on 401, with the server message', async () => {
    const events: ReturnType<typeof deferred<Response>>[] = []
    const { client, calls, storage, states } = makeClient(connectAndHold(events))
    await client.connect('http://localhost:1440', 'ABCD2345')

    events[0]!.resolve(jsonResponse(401, { detail: 'Unbekanntes Token.' }))
    await flush()

    expect(client.info.status).toBe('ended')
    expect(client.info.message).toBe('Unbekanntes Token.')
    expect(states[states.length - 1]!.status).toBe('ended')
    expect(storage.map.has('pdtp:link')).toBe(false)
    // No further requests, even after a long wait.
    const before = calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()
    expect(calls.length).toBe(before)
  })
})

describe('posting rolls', () => {
  it('retries a failed post with backoff until it succeeds', async () => {
    const events: ReturnType<typeof deferred<Response>>[] = []
    let postCalls = 0
    const { client, calls } = makeClient((url) => {
      if (url.endsWith('/connect')) {
        return jsonResponse(200, { token: 'token-1', user: 'A', server: 'S' })
      }
      if (url.includes('/events')) {
        const d = deferred<Response>()
        events.push(d)
        return d.promise
      }
      postCalls++
      if (postCalls < 3) return Promise.reject(new Error('network'))
      return jsonResponse(200, { status: 'ok' })
    })
    await client.connect('http://localhost:1440', 'ABCD2345')

    const result = client.postRoll('roll 1', { status: 'rolling' })
    await flush()
    expect(postCalls).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
    expect(postCalls).toBe(2)
    await vi.advanceTimersByTimeAsync(2000)
    await flush()
    expect(postCalls).toBe(3)
    expect(await result).toBe('ok')

    const postCall = calls.find((c) => c.url.includes('/rolls/'))!
    expect(postCall.url).toBe('http://localhost:1440/api/dice-link/app/rolls/roll%201')
    expect(postCall.init?.method).toBe('POST')
    expect(JSON.parse(String(postCall.init?.body))).toEqual({ status: 'rolling' })
    expect((postCall.init!.headers as Record<string, string>).Authorization).toBe('Bearer token-1')
  })

  it('does not retry a 409', async () => {
    const events: ReturnType<typeof deferred<Response>>[] = []
    let postCalls = 0
    const { client } = makeClient((url) => {
      if (url.endsWith('/connect')) {
        return jsonResponse(200, { token: 'token-1', user: 'A', server: 'S' })
      }
      if (url.includes('/events')) {
        const d = deferred<Response>()
        events.push(d)
        return d.promise
      }
      postCalls++
      return jsonResponse(409, { detail: 'Wurf ist nicht mehr offen.' })
    })
    await client.connect('http://localhost:1440', 'ABCD2345')

    expect(await client.postRoll('r1', { values: [4] })).toBe('conflict')
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()
    expect(postCalls).toBe(1)
  })

  it('ends the link when a post is answered with 401', async () => {
    const events: ReturnType<typeof deferred<Response>>[] = []
    const { client } = makeClient((url) => {
      if (url.endsWith('/connect')) {
        return jsonResponse(200, { token: 'token-1', user: 'A', server: 'S' })
      }
      if (url.includes('/events')) {
        const d = deferred<Response>()
        events.push(d)
        return d.promise
      }
      return jsonResponse(401, { detail: 'Link beendet.' })
    })
    await client.connect('http://localhost:1440', 'ABCD2345')

    expect(await client.postRoll('r1', { values: [4] })).toBe('ended')
    expect(client.info.status).toBe('ended')
    expect(client.info.message).toBe('Link beendet.')
  })
})

describe('posting the hero', () => {
  it('sends key and character, and treats a 409 as terminal', async () => {
    const events: ReturnType<typeof deferred<Response>>[] = []
    let postCalls = 0
    const { client, calls } = makeClient((url) => {
      if (url.endsWith('/connect')) {
        return jsonResponse(200, { token: 'token-1', user: 'A', server: 'S' })
      }
      if (url.includes('/events')) {
        const d = deferred<Response>()
        events.push(d)
        return d.promise
      }
      postCalls++
      return jsonResponse(409, { detail: 'Der Link folgt keinem Helden.' })
    })
    await client.connect('http://localhost:1440', 'ABCD2345')

    const character = createCharacter('session-helper:test')
    character.info.name = 'Testheld'
    expect(await client.postHero('3', character)).toBe('conflict')

    const postCall = calls.find((c) => c.url.includes('/character'))!
    expect(postCall.url).toBe('http://localhost:1440/api/dice-link/app/character')
    expect(postCall.init!.method).toBe('POST')
    const body = JSON.parse(String(postCall.init!.body)) as {
      key: string
      character: { id: string; info: { name: string } }
    }
    expect(body.key).toBe('3')
    expect(body.character.id).toBe('session-helper:test')
    expect(body.character.info.name).toBe('Testheld')

    // No retry on a 409.
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()
    expect(postCalls).toBe(1)
  })
})

describe('posting own throws', () => {
  const OWN = { kind: 'attribute', attribute: 'MU', values: [7] } as const

  async function linked(answer: () => Response | Promise<Response>) {
    const posted: Record<string, unknown>[] = []
    const { fetchFn } = makeFetch((url, init) => {
      if (url.endsWith('/connect')) {
        return jsonResponse(200, { token: 't', user: 'Kim', server: 'Helper' })
      }
      if (url.endsWith('/throws')) {
        posted.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return answer()
      }
      return new Promise<Response>(() => {})
    })
    const states: LinkStateInfo[] = []
    const client = new SessionLinkClient({
      fetchFn,
      storage: memoryStorage(),
      hooks: { onSnapshot: () => {}, onState: (state) => states.push(state) },
      retryDelays: [0],
    })
    await client.connect('https://helper.example', 'ABCD2345')
    return { client, posted, states }
  }

  it('sends id, hero and dice and returns what became of it', async () => {
    const { client, posted } = await linked(() =>
      jsonResponse(200, { shown: true, text: 'Gelungen (7 gegen 12)', tone: 'good' }),
    )
    expect(await client.postThrow('throw-01', '3', { ...OWN, values: [7] })).toEqual({
      shown: true,
      text: 'Gelungen (7 gegen 12)',
      tone: 'good',
    })
    expect(posted).toEqual([
      { id: 'throw-01', key: '3', kind: 'attribute', attribute: 'MU', values: [7] },
    ])
  })

  it('repeats the same id on network trouble, but not forever', async () => {
    const { client, posted } = await linked(() => Promise.reject(new TypeError('offline')))
    const pending = client.postThrow('throw-01', '3', { ...OWN, values: [7] })
    await vi.advanceTimersByTimeAsync(100)
    const answer = await pending
    expect(answer).toMatchObject({ shown: false, tone: 'bad' })
    expect(posted).toHaveLength(4)
    expect(new Set(posted.map((body) => body.id))).toEqual(new Set(['throw-01']))
  })

  it('shows the reason when the server refuses', async () => {
    const { client, posted } = await linked(() => jsonResponse(400, { detail: 'Unbekannt.' }))
    expect(await client.postThrow('throw-01', '3', { ...OWN, values: [7] })).toEqual({
      shown: false,
      text: 'Unbekannt.',
      tone: 'bad',
    })
    expect(posted).toHaveLength(1)
  })

  it('ends the link on 401', async () => {
    const { client, states } = await linked(() => jsonResponse(401, { detail: 'Beendet.' }))
    expect(await client.postThrow('throw-01', '3', { ...OWN, values: [7] })).toBeNull()
    expect(states[states.length - 1]).toMatchObject({ status: 'ended', message: 'Beendet.' })
  })
})

describe('resume and disconnect', () => {
  it('resumes a link whose token survived a reload', async () => {
    const events: ReturnType<typeof deferred<Response>>[] = []
    const { client, calls, storage } = makeClient(connectAndHold(events))
    storage.map.set(
      'pdtp:link',
      JSON.stringify({
        server: 'http://localhost:1440',
        token: 'token-9',
        user: 'Alice',
        serverName: 'Mein SH',
      }),
    )

    expect(client.resume()).toBe(true)
    expect(client.info.status).toBe('connected')
    expect(calls).toHaveLength(1)
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer token-9')
  })

  it('does not resume without a stored token', () => {
    const { client, calls } = makeClient(connectAndHold([]))
    expect(client.resume()).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it('disconnect deletes the link on the server and stops the loop', async () => {
    const events: ReturnType<typeof deferred<Response>>[] = []
    const { client, calls, storage } = makeClient((url, init) => {
      if (url.endsWith('/connect')) {
        return jsonResponse(200, { token: 'token-1', user: 'A', server: 'S' })
      }
      if (url.includes('/events')) {
        const d = deferred<Response>()
        events.push(d)
        return d.promise
      }
      if (init?.method === 'DELETE') return jsonResponse(200, { status: 'ok' })
      throw new Error(url)
    })
    await client.connect('http://localhost:1440', 'ABCD2345')

    await client.disconnect()

    expect(client.info.status).toBe('idle')
    expect(storage.map.has('pdtp:link')).toBe(false)
    const deleteCall = calls.find((c) => c.init?.method === 'DELETE')!
    expect(deleteCall.url).toBe('http://localhost:1440/api/dice-link/app')
    // The pending events request is never answered; no new ones appear.
    const before = calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()
    expect(calls.length).toBe(before)
  })
})
