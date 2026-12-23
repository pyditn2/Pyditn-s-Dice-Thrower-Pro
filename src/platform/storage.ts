/** Characters live in localStorage. In a browser, that can be cleared behind the user's back. */
import { isTauri } from '@tauri-apps/api/core'

export function isStoredInBrowser(): boolean {
  return !isTauri()
}

/**
 * Asks the browser to keep the saved data even when it cleans up. Call it after a user action that
 * creates data worth keeping: some browsers show a prompt. The answer may be no, so exports stay
 * the only real backup.
 */
export async function requestPersistentStorage(): Promise<void> {
  // Missing outside secure contexts (plain http).
  const storage = navigator.storage as StorageManager | undefined
  if (!isStoredInBrowser() || !storage?.persist) return
  try {
    if (!(await storage.persisted())) await storage.persist()
  } catch (error) {
    console.warn('Could not request persistent storage', error)
  }
}
