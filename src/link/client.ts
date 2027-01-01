/**
 * The PDTP side of the Session Helper link: connect, the events long-poll (one request at a
 * time, the next one right after the answer), posting rolls and heroes. No Vue here; state goes
 * out through callbacks. Everything from the network is validated in protocol.ts first.
 */
import type { Character } from '@/domain/character'
import { asString, isObject } from '@/persistence/schema'
import {
  errorDetail,
  normalizeServer,
  parseConnectAnswer,
  parseSnapshot,
  parseThrowAnswer,
  type LinkSnapshot,
  type OwnThrow,
  type ThrowAnswer,
} from './protocol'

export type LinkStatus = 'idle' | 'connecting' | 'connected' | 'interrupted' | 'ended'

export interface LinkStateInfo {
  status: LinkStatus
  /** German message, e.g. why the link ended. */
  message: string | null
  server: string | null
  serverName: string | null
  user: string | null
}

export type PostResult = 'ok' | 'conflict' | 'ended'

export type RollPost = { status: 'rolling' } | { values: number[] } | { error: string }

export interface ClientHooks {
  onSnapshot: (snapshot: LinkSnapshot) => void
  onState: (state: LinkStateInfo) => void
}

export interface ClientOptions {
  hooks: ClientHooks
  fetchFn?: typeof fetch
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  /** Label of this PDTP instance, sent with connect. */
  label?: string
  /** Retry delays in ms after network trouble; the last one repeats. */
  retryDelays?: number[]
}

const STORAGE_KEY = 'pdtp:link'
const EVENTS_WAIT = 25
const DEFAULT_RETRY_DELAYS = [1000, 2000, 5000, 10000]
/** An own throw that cannot be sent for this many tries is old news at the table. */
const MAX_THROW_TRIES = 4

interface StoredLink {
  server: string
  token: string
  user: string
  serverName: string
}

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown
  } catch {
    return null
  }
}

export class SessionLinkClient {
  private readonly hooks: ClientHooks
  private readonly fetchFn: typeof fetch
  private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  private readonly label: string
  private readonly retryDelays: number[]
  private state: LinkStateInfo = {
    status: 'idle',
    message: null,
    server: null,
    serverName: null,
    user: null,
  }
  private token: string | null = null
  /** The running events loop. Every new link gets its own, so an old one can never act for it. */
  private loop: AbortController | null = null
  private seen = 0
  private heroRev = ''
  private failures = 0

  constructor(options: ClientOptions) {
    this.hooks = options.hooks
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init))
    this.storage =
      options.storage ?? (typeof window === 'undefined' ? memoryStorage() : window.sessionStorage)
    this.label = options.label ?? 'PDTP im Browser'
    this.retryDelays = options.retryDelays ?? DEFAULT_RETRY_DELAYS
  }

  get info(): LinkStateInfo {
    return this.state
  }

  private setState(patch: Partial<LinkStateInfo>): void {
    this.state = { ...this.state, ...patch }
    this.hooks.onState(this.state)
  }

  /** Connects with a pairing code. Returns null on success, a German error message otherwise. */
  async connect(serverRaw: string, code: string): Promise<string | null> {
    const server = normalizeServer(serverRaw)
    if (!server) return 'Die Adresse ist keine gültige http(s)-Adresse.'
    // An existing link keeps running until the new one stands.
    const previous = this.token ? this.state : null
    const refuse = (message: string): string => {
      if (!previous) this.setState({ status: 'idle', message })
      return message
    }
    if (!previous) {
      this.setState({ status: 'connecting', message: null, server, serverName: null, user: null })
    }

    let response: Response
    try {
      response = await this.fetchFn(`${server}/api/dice-link/app/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ code, label: this.label }),
      })
    } catch {
      return refuse('Der Server ist nicht erreichbar.')
    }
    const body = await safeJson(response)
    if (response.status === 404) {
      return refuse(errorDetail(body) ?? 'Der Code ist ungültig oder abgelaufen.')
    }
    if (!response.ok) {
      return refuse(errorDetail(body) ?? `Der Server antwortet mit Fehler ${response.status}.`)
    }
    const answer = parseConnectAnswer(body)
    if (!answer) return refuse('Der Server antwortet unverständlich.')

    this.stopLoop()
    this.token = answer.token
    this.remember({ server, token: answer.token, user: answer.user, serverName: answer.server })
    this.seen = 0
    this.heroRev = ''
    this.failures = 0
    this.setState({
      status: 'connected',
      message: null,
      server,
      serverName: answer.server,
      user: answer.user,
    })
    this.startLoop()
    return null
  }

  /** Resumes a link whose token survived a reload (sessionStorage). */
  resume(): boolean {
    const stored = this.readStored()
    if (!stored) return false
    this.token = stored.token
    this.seen = 0
    this.heroRev = ''
    this.failures = 0
    this.setState({
      status: 'connected',
      message: null,
      server: stored.server,
      serverName: stored.serverName,
      user: stored.user,
    })
    this.startLoop()
    return true
  }

  /** Ends the link here and on the server. */
  async disconnect(): Promise<void> {
    const server = this.state.server
    const token = this.token
    this.stopLoop()
    this.token = null
    this.forget()
    this.setState({ status: 'idle', message: null, server: null, serverName: null, user: null })
    if (!server || !token) return
    try {
      await this.fetchFn(`${server}/api/dice-link/app`, {
        method: 'DELETE',
        headers: this.authHeaders(token),
      })
    } catch {
      // The link is ended here either way.
    }
  }

  /** Posts a roll answer; retries on network trouble until the server refuses (409) or the link ends (401). */
  async postRoll(id: string, body: RollPost): Promise<PostResult> {
    return this.postWithRetry(`/api/dice-link/app/rolls/${encodeURIComponent(id)}`, body)
  }

  /** Posts the linked hero; retries on network trouble until the server refuses (409) or the link ends (401). */
  async postHero(key: string, character: Character): Promise<PostResult> {
    return this.postWithRetry('/api/dice-link/app/character', { key, character })
  }

  /**
   * Posts a throw the user made here. The id lets the server notice a repeated message, so a
   * retry never shows the throw twice. Null when the link ended.
   */
  async postThrow(id: string, heroKey: string | null, own: OwnThrow): Promise<ThrowAnswer | null> {
    const response = await this.send(
      '/api/dice-link/app/throws',
      { id, key: heroKey, ...own },
      MAX_THROW_TRIES,
    )
    if (response === 'ended') return null
    const body = response && (await safeJson(response))
    const answer = response?.ok ? parseThrowAnswer(body) : null
    return (
      answer ?? {
        shown: false,
        text: errorDetail(body) ?? 'Der Wurf kam am Spieltisch nicht an.',
        tone: 'bad',
      }
    )
  }

  private authHeaders(token: string): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      'X-Requested-With': 'XMLHttpRequest',
    }
  }

  private async postWithRetry(path: string, body: unknown): Promise<PostResult> {
    const response = await this.send(path, body)
    if (!response || response === 'ended') return 'ended'
    if (response.ok) return 'ok'
    // 409, and 400 and other definite rejections: retrying would not change them.
    if (response.status !== 409) {
      console.warn(`Post ${path} wurde mit Status ${response.status} abgelehnt`)
    }
    return 'conflict'
  }

  /** Posts until the server answers with something other than an error of its own; null after `maxTries`. */
  private async send(
    path: string,
    body: unknown,
    maxTries = Infinity,
  ): Promise<Response | 'ended' | null> {
    // Server and token belong together and to this link: never retry with those of a later one.
    const server = this.state.server
    const token = this.token
    if (!server || !token) return 'ended'
    let failures = 0
    for (;;) {
      if (this.token !== token) return 'ended'
      if (failures >= maxTries) return null
      let response: Response
      try {
        response = await this.fetchFn(server + path, {
          method: 'POST',
          headers: { ...this.authHeaders(token), 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      } catch {
        failures++
        await sleep(this.retryDelay(failures))
        continue
      }
      if (response.status === 401) {
        const message = errorDetail(await safeJson(response))
        if (this.token === token) this.end(message ?? 'Die Verbindung wurde vom Server beendet.')
        return 'ended'
      }
      if (response.status >= 500) {
        failures++
        await sleep(this.retryDelay(failures))
        continue
      }
      return response
    }
  }

  private retryDelay(failures: number): number {
    return this.retryDelays[Math.min(failures - 1, this.retryDelays.length - 1)] ?? 10000
  }

  private startLoop(): void {
    this.stopLoop()
    const server = this.state.server
    if (!server || !this.token) return
    this.loop = new AbortController()
    void this.eventsLoop(server, this.token, this.loop.signal)
  }

  private stopLoop(): void {
    this.loop?.abort()
    this.loop = null
  }

  /** One request at a time; the next one goes out right after the answer. */
  private async eventsLoop(server: string, token: string, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const startedAt = Date.now()
      const seenBefore = this.seen
      const url = `${server}/api/dice-link/app/events?seen=${this.seen}&hero=${encodeURIComponent(this.heroRev)}&wait=${EVENTS_WAIT}`
      let response: Response
      try {
        response = await this.fetchFn(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal,
        })
      } catch {
        if (signal.aborted) return
        await this.trouble()
        continue
      }
      if (signal.aborted) return
      if (response.status === 401) {
        const message = errorDetail(await safeJson(response))
        if (!signal.aborted) this.end(message ?? 'Die Verbindung wurde vom Server beendet.')
        return
      }
      if (!response.ok) {
        await this.trouble()
        continue
      }
      const snapshot = parseSnapshot(await safeJson(response))
      if (signal.aborted) return
      if (!snapshot) {
        await this.trouble()
        continue
      }
      this.failures = 0
      if (this.state.status !== 'connected') this.setState({ status: 'connected', message: null })
      this.seen = snapshot.version
      this.heroRev = snapshot.hero ? snapshot.hero.rev : ''
      this.hooks.onSnapshot(snapshot)
      // Nothing new and no waiting: something between here and the server cuts the wait short.
      if (snapshot.version === seenBefore && Date.now() - startedAt < 500) await sleep(1000)
    }
  }

  private async trouble(): Promise<void> {
    this.failures++
    if (this.state.status === 'connected') {
      this.setState({ status: 'interrupted', message: 'Verbindung unterbrochen – neuer Versuch.' })
    }
    await sleep(this.retryDelay(this.failures))
  }

  /** 401: the link is ended for good. */
  private end(message: string): void {
    this.stopLoop()
    this.token = null
    this.forget()
    this.setState({
      status: 'ended',
      message,
      server: null,
      serverName: null,
      user: null,
    })
  }

  private remember(stored: StoredLink): void {
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(stored))
    } catch {
      // Full or private mode: the link simply does not survive a reload.
    }
  }

  private readStored(): StoredLink | null {
    try {
      const raw = this.storage.getItem(STORAGE_KEY)
      if (!raw) return null
      const parsed: unknown = JSON.parse(raw)
      if (!isObject(parsed)) return null
      const server = normalizeServer(parsed.server)
      const token = asString(parsed.token)
      if (!server || !token) return null
      return { server, token, user: asString(parsed.user), serverName: asString(parsed.serverName) }
    } catch {
      return null
    }
  }

  private forget(): void {
    try {
      this.storage.removeItem(STORAGE_KEY)
    } catch {
      // Ignore.
    }
  }
}
