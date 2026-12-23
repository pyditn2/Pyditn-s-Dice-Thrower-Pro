import { afterEach, describe, expect, it, vi } from 'vitest'

import { requestPersistentStorage } from '../storage'

function stubStorage(persisted: boolean) {
  const storage = {
    persisted: vi.fn<() => Promise<boolean>>(async () => persisted),
    persist: vi.fn<() => Promise<boolean>>(async () => true),
  }
  vi.stubGlobal('navigator', { storage })
  return storage
}

describe('requestPersistentStorage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('asks once and not again when already granted', async () => {
    const fresh = stubStorage(false)
    await requestPersistentStorage()
    expect(fresh.persist).toHaveBeenCalledOnce()

    const granted = stubStorage(true)
    await requestPersistentStorage()
    expect(granted.persist).not.toHaveBeenCalled()
  })

  it('does nothing where the browser does not support it', async () => {
    vi.stubGlobal('navigator', {})
    await expect(requestPersistentStorage()).resolves.toBeUndefined()
  })
})
