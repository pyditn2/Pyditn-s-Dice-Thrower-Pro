import { onScopeDispose, readonly, ref, shallowRef, watch } from 'vue'

import { getDiceEngine, type DiceEngine, type DieSpec } from '@/engine'
import { useSettingsStore } from '@/stores/settings'

const engine = shallowRef<DiceEngine | null>(null)
const loadError = ref<string | null>(null)
const rolling = ref(false)
const viewCount = ref(1)
let started = false

/** Creates the engine once and keeps it in sync with the settings. Call from App.vue. */
export function startDiceEngine(): void {
  if (started) return
  started = true
  const settings = useSettingsStore()
  getDiceEngine().then(
    (instance) => {
      engine.value = instance
      instance.subscribe((state) => {
        rolling.value = state.rolling
        viewCount.value = state.viewCount
      })
      watch(
        () => settings.settings,
        (s) => {
          instance.setSpeed(s.simSpeed)
          instance.setThrow(s.throw)
          instance.setMuted(s.muted)
        },
        { deep: true, immediate: true },
      )
      syncEngineViews()
    },
    (error: unknown) => {
      console.error('Dice engine failed to start', error)
      loadError.value = 'Die 3D-Würfel konnten nicht gestartet werden (WebGL nicht verfügbar?).'
    },
  )
}

export function useDiceEngine() {
  async function roll(dice: DieSpec[]): Promise<number[]> {
    const instance = engine.value ?? (await getDiceEngine())
    return instance.roll(dice)
  }

  return {
    engine: readonly(engine),
    loadError: readonly(loadError),
    rolling: readonly(rolling),
    viewCount: readonly(viewCount),
    roll,
    resetCameras: () => engine.value?.resetCameras(),
    // Through here, not through `engine` above: that one is write-protected all the way down, so
    // a roll finished with it would read the dice where they started.
    finishNow: () => engine.value?.finishNow(),
    frames: () => engine.value?.frames ?? 0,
  }
}

/** Resolves once no roll is running (immediately when the engine is free). */
export function waitForEngineIdle(): Promise<void> {
  if (!rolling.value) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = watch(rolling, (value) => {
      if (!value) {
        stop()
        resolve()
      }
    })
  })
}

// --- views: a stack of layers ----------------------------------------------------------------------
// The tabs use layer 0; an overlay (the link roll panel) uses a higher layer and gets the
// engine's views while it is on top. When it goes away, the tab gets its views back.

interface ViewEntry {
  layer: number
  seq: number
  canvases: () => HTMLCanvasElement[]
}

const viewEntries: ViewEntry[] = []
let viewSeq = 0

function topEntry(): ViewEntry | null {
  let top: ViewEntry | null = null
  for (const entry of viewEntries) {
    if (!top || entry.layer > top.layer || (entry.layer === top.layer && entry.seq > top.seq)) {
      top = entry
    }
  }
  return top
}

function syncEngineViews(): void {
  engine.value?.attachViews(topEntry()?.canvases() ?? [])
}

/**
 * Attaches view canvases to the engine for the lifetime of the calling component. Entries
 * stack by layer (and recency inside a layer); only the top entry's canvases are attached.
 */
export function useEngineViews(
  canvases: () => HTMLCanvasElement[],
  options: { layer?: number } = {},
): void {
  const entry: ViewEntry = { layer: options.layer ?? 0, seq: ++viewSeq, canvases }
  viewEntries.push(entry)
  syncEngineViews()

  const stop = watch([engine, canvases], syncEngineViews, { flush: 'post' })
  onScopeDispose(() => {
    stop()
    const index = viewEntries.indexOf(entry)
    if (index >= 0) viewEntries.splice(index, 1)
    syncEngineViews()
  })
}
