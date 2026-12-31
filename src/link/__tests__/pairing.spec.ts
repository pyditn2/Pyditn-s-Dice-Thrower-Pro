import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  PairingHub,
  parsePairingLink,
  stripLocationPairing,
  takeLocationRequest,
  type ChannelLike,
  type PairingRequest,
} from '../pairing'

/** A fake BroadcastChannel bus: delivers to all other channels, asynchronously. */
class FakeBus {
  private readonly channels = new Set<FakeChannel>()
  readonly posted: { from: string; message: unknown }[] = []

  register(channel: FakeChannel): void {
    this.channels.add(channel)
  }

  unregister(channel: FakeChannel): void {
    this.channels.delete(channel)
  }

  deliver(from: FakeChannel, message: unknown): void {
    this.posted.push({ from: from.name, message })
    for (const channel of this.channels) {
      if (channel === from) continue
      queueMicrotask(() => channel.onmessage?.({ data: message }))
    }
  }
}

class FakeChannel implements ChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null = null

  constructor(
    private readonly bus: FakeBus,
    readonly name: string,
  ) {
    bus.register(this)
  }

  postMessage(message: unknown): void {
    this.bus.deliver(this, message)
  }

  close(): void {
    this.bus.unregister(this)
  }
}

async function flush(times = 20): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

const request: PairingRequest = { server: 'http://localhost:1440', code: 'ABCD2345' }

let bus: FakeBus
let factory: (name: string) => ChannelLike

beforeEach(() => {
  vi.useFakeTimers()
  bus = new FakeBus()
  factory = (name) => new FakeChannel(bus, name)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('PairingHub', () => {
  it('lets an open window take the request: ask, offer, pick', async () => {
    const openRequests: PairingRequest[] = []
    const open = new PairingHub({
      createChannel: factory,
      windowId: 'open',
      onRequest: (r) => openRequests.push(r),
    })
    open.start()

    const askerRequests: PairingRequest[] = []
    let handedOver = false
    const asker = new PairingHub({
      createChannel: factory,
      windowId: 'asker',
      onRequest: (r) => askerRequests.push(r),
      onHandedOver: () => {
        handedOver = true
      },
    })

    asker.ask(request)
    await flush()
    // The open window offered, but nothing is decided before the 400 ms are over.
    expect(openRequests).toEqual([])
    expect(handedOver).toBe(false)

    await vi.advanceTimersByTimeAsync(399)
    await flush()
    expect(openRequests).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    await flush()
    expect(handedOver).toBe(true)
    expect(askerRequests).toEqual([])
    expect(openRequests).toEqual([request])

    open.stop()
    asker.stop()
  })

  it('takes the request itself when nobody answers within 400 ms', async () => {
    const requests: PairingRequest[] = []
    const asker = new PairingHub({
      createChannel: factory,
      windowId: 'alone',
      onRequest: (r) => requests.push(r),
    })

    asker.ask(request)
    await vi.advanceTimersByTimeAsync(399)
    await flush()
    expect(requests).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    await flush()
    expect(requests).toEqual([request])
    asker.stop()
  })

  it('ignores an offer that arrives after the decision', async () => {
    const requests: PairingRequest[] = []
    const asker = new PairingHub({
      createChannel: factory,
      windowId: 'alone',
      onRequest: (r) => requests.push(r),
    })
    asker.ask(request)
    await vi.advanceTimersByTimeAsync(400)
    await flush()
    expect(requests).toEqual([request])

    // A late window offers for the (already decided) ask.
    const askMessage = bus.posted.find((p) => (p.message as { type?: string }).type === 'ask')!
      .message as { askId: string }
    const late = new FakeChannel(bus, 'late')
    late.postMessage({ type: 'offer', askId: askMessage.askId, windowId: 'late' })
    await flush()
    expect(requests).toEqual([request])
    asker.stop()
  })

  it('ignores garbage and messages from itself', async () => {
    const requests: PairingRequest[] = []
    const hub = new PairingHub({
      createChannel: factory,
      windowId: 'self',
      onRequest: (r) => requests.push(r),
    })
    hub.start()
    const other = new FakeChannel(bus, 'other')
    for (const message of [
      null,
      42,
      'x',
      {},
      { type: 'ask' },
      { type: 'ask', askId: 'a', windowId: 'self', server: 'ftp://x', code: 'ABCD2345' },
      { type: 'ask', askId: 'a', windowId: 'other', server: 'http://x', code: 'bad' },
      { type: 'nonsense', askId: 'a', windowId: 'other' },
    ]) {
      other.postMessage(message)
    }
    await flush()
    await vi.advanceTimersByTimeAsync(1000)
    await flush()
    expect(requests).toEqual([])
    hub.stop()
  })

  it('listens without posting anything on its own', () => {
    const hub = new PairingHub({ createChannel: factory, windowId: 'quiet' })
    hub.start()
    expect(bus.posted).toEqual([])
    hub.stop()
  })
})

describe('parsePairingLink', () => {
  it('parses a full URL and a bare hash', () => {
    expect(
      parsePairingLink(
        'http://localhost:1430/#/verbinden?server=http%3A%2F%2Flocalhost%3A1440&code=ABCD2345',
      ),
    ).toEqual({ server: 'http://localhost:1440', code: 'ABCD2345' })
    expect(parsePairingLink('#/verbinden?server=https://sh.example&code=ABCD2345')).toEqual({
      server: 'https://sh.example',
      code: 'ABCD2345',
    })
  })

  it('rejects anything without a valid route, server or code', () => {
    for (const text of [
      'http://localhost:1430/#/',
      '#/verbinden',
      '#/verbinden?server=ftp://x&code=ABCD2345',
      '#/verbinden?server=http://x&code=bad',
      'garbage',
    ]) {
      expect(parsePairingLink(text)).toBeNull()
    }
  })
})

describe('stripLocationPairing', () => {
  it('removes the link from the address at once and hands the request over once', () => {
    const replaced: string[] = []
    const location = {
      hash: '#/verbinden?server=http%3A%2F%2Flocalhost%3A1440&code=ABCD2345',
      pathname: '/index.html',
      search: '',
    } as Location
    const history = {
      replaceState: (_data: unknown, _unused: string, url: string) => replaced.push(url),
    } as unknown as History

    stripLocationPairing(location, history)

    expect(replaced).toEqual(['/index.html#/'])
    expect(takeLocationRequest()).toEqual({ server: 'http://localhost:1440', code: 'ABCD2345' })
    expect(takeLocationRequest()).toBeNull()
  })

  it('leaves a clean address alone', () => {
    const replaced: string[] = []
    const location = { hash: '#/', pathname: '/', search: '' } as Location
    const history = {
      replaceState: (_data: unknown, _unused: string, url: string) => replaced.push(url),
    } as unknown as History

    stripLocationPairing(location, history)

    expect(replaced).toEqual([])
    expect(takeLocationRequest()).toBeNull()
  })
})
