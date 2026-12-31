/**
 * Pairing between PDTP windows over BroadcastChannel('pdtp:link'): the new window asks, open
 * windows offer, the asker picks one, and without an answer within 400 ms it takes the request
 * itself. Also reads the pairing link out of the address and removes it at once.
 */
import { normalizeServer, PAIRING_CODE } from './protocol'

export const PAIRING_CHANNEL = 'pdtp:link'
/** How long a new window waits for offers before taking the request itself. */
export const PAIRING_ANSWER_MS = 400
/** How long an open window remembers an ask it offered for. */
const OFFER_TTL_MS = 10_000

export interface PairingRequest {
  server: string
  code: string
}

/** The parts of BroadcastChannel the hub uses; injectable for tests. */
export interface ChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null
  postMessage(message: unknown): void
  close(): void
}

export type ChannelFactory = (name: string) => ChannelLike

// The DOM type of BroadcastChannel is narrower than ChannelLike (MessageEvent vs { data }), so
// the default factory asserts the minimal interface the hub actually uses.
const defaultChannelFactory: ChannelFactory = (name) =>
  new BroadcastChannel(name) as unknown as ChannelLike

/** For 'ask' and 'offer' windowId is the sender; for 'pick' it is the chosen window. */
type PairingMessage =
  | { type: 'ask'; askId: string; windowId: string; server: string; code: string }
  | { type: 'offer'; askId: string; windowId: string }
  | { type: 'pick'; askId: string; windowId: string }

function randomId(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function parseMessage(raw: unknown): PairingMessage | null {
  if (typeof raw !== 'object' || raw === null) return null
  const msg = raw as Record<string, unknown>
  const askId = typeof msg.askId === 'string' ? msg.askId : ''
  const windowId = typeof msg.windowId === 'string' ? msg.windowId : ''
  if (!askId || !windowId) return null
  switch (msg.type) {
    case 'ask': {
      const server = normalizeServer(msg.server)
      const code = typeof msg.code === 'string' ? msg.code : ''
      if (!server || !PAIRING_CODE.test(code)) return null
      return { type: 'ask', askId, windowId, server, code }
    }
    case 'offer':
    case 'pick':
      return { type: msg.type, askId, windowId }
    default:
      return null
  }
}

export interface PairingHubOptions {
  createChannel?: ChannelFactory
  windowId?: string
  /** A request this window should connect with (picked by the asker, or taken itself). */
  onRequest?: (request: PairingRequest) => void
  /** Another window took the request; this window should say so and close itself. */
  onHandedOver?: () => void
}

export class PairingHub {
  private readonly createChannel: ChannelFactory
  private readonly windowId: string
  private readonly onRequest?: (request: PairingRequest) => void
  private readonly onHandedOver?: () => void
  private channel: ChannelLike | null = null
  /** Asks this window offered for, by askId. */
  private readonly offers = new Map<string, PairingRequest>()
  private readonly offerTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Our own pending ask. */
  private askId: string | null = null
  private askOffers: string[] = []
  private askTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: PairingHubOptions = {}) {
    this.createChannel = options.createChannel ?? defaultChannelFactory
    this.windowId = options.windowId ?? randomId()
    this.onRequest = options.onRequest
    this.onHandedOver = options.onHandedOver
  }

  /** Listens for asks from other windows. Posts nothing on its own. */
  start(): void {
    if (this.channel) return
    this.channel = this.createChannel(PAIRING_CHANNEL)
    this.channel.onmessage = (event) => this.handle(event.data)
  }

  stop(): void {
    this.cancelAsk()
    for (const timer of this.offerTimers.values()) clearTimeout(timer)
    this.offerTimers.clear()
    this.offers.clear()
    this.channel?.close()
    this.channel = null
  }

  /** The new-window flow: ask the open windows; take the request if nobody answers in time. */
  ask(request: PairingRequest): void {
    this.start()
    const channel = this.channel
    if (!channel) return
    this.cancelAsk()
    const askId = randomId()
    this.askId = askId
    this.askOffers = []
    const message: PairingMessage = {
      type: 'ask',
      askId,
      windowId: this.windowId,
      server: request.server,
      code: request.code,
    }
    channel.postMessage(message)
    this.askTimer = setTimeout(() => this.finishAsk(request), PAIRING_ANSWER_MS)
  }

  private finishAsk(request: PairingRequest): void {
    this.askTimer = null
    const askId = this.askId
    this.askId = null
    const chosen = this.askOffers[0]
    this.askOffers = []
    if (askId && chosen) {
      const message: PairingMessage = { type: 'pick', askId, windowId: chosen }
      this.channel?.postMessage(message)
      this.onHandedOver?.()
    } else {
      this.onRequest?.(request)
    }
  }

  private cancelAsk(): void {
    if (this.askTimer) clearTimeout(this.askTimer)
    this.askTimer = null
    this.askId = null
    this.askOffers = []
  }

  private handle(raw: unknown): void {
    const msg = parseMessage(raw)
    if (!msg) return
    if (msg.type === 'pick') {
      // Here windowId is the chosen window, not the sender.
      const request = this.offers.get(msg.askId)
      this.offers.delete(msg.askId)
      const timer = this.offerTimers.get(msg.askId)
      if (timer) {
        clearTimeout(timer)
        this.offerTimers.delete(msg.askId)
      }
      if (request && msg.windowId === this.windowId) this.onRequest?.(request)
      return
    }
    if (msg.windowId === this.windowId) return
    switch (msg.type) {
      case 'ask': {
        // Offer to take it; remember the request until a pick arrives (or the offer expires).
        this.offers.set(msg.askId, { server: msg.server, code: msg.code })
        const message: PairingMessage = { type: 'offer', askId: msg.askId, windowId: this.windowId }
        this.channel?.postMessage(message)
        const old = this.offerTimers.get(msg.askId)
        if (old) clearTimeout(old)
        this.offerTimers.set(
          msg.askId,
          setTimeout(() => {
            this.offers.delete(msg.askId)
            this.offerTimers.delete(msg.askId)
          }, OFFER_TTL_MS),
        )
        break
      }
      case 'offer': {
        if (msg.askId === this.askId && !this.askOffers.includes(msg.windowId)) {
          this.askOffers.push(msg.windowId)
        }
        break
      }
    }
  }
}

// --- the link in the address -----------------------------------------------------------------------

const ROUTE = '#/verbinden'

/** Parses `#/verbinden?server=…&code=…` (or a full URL containing it) into a request. */
export function parsePairingLink(text: string): PairingRequest | null {
  const index = text.indexOf(ROUTE)
  if (index < 0) return null
  const rest = text.slice(index + ROUTE.length)
  const question = rest.indexOf('?')
  if (question < 0) return null
  const params = new URLSearchParams(rest.slice(question + 1))
  const server = normalizeServer(params.get('server'))
  const code = params.get('code') ?? ''
  if (!server || !PAIRING_CODE.test(code)) return null
  return { server, code }
}

let locationRequest: PairingRequest | null = null

/**
 * Reads the pairing link from the address and removes it at once (history.replaceState), so it
 * never survives a reload. Runs before the router starts (imported first in main.ts); the
 * request is handed to the app via takeLocationRequest().
 */
export function stripLocationPairing(location: Location, history: History): void {
  const hash = location.hash
  if (!hash.startsWith(ROUTE)) return
  locationRequest = parsePairingLink(hash)
  history.replaceState(null, '', location.pathname + location.search + '#/')
}

/** The request from the address, once. */
export function takeLocationRequest(): PairingRequest | null {
  const request = locationRequest
  locationRequest = null
  return request
}
