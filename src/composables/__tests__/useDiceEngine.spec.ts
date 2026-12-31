import { createPinia, setActivePinia } from 'pinia'
import { expect, it, vi } from 'vitest'

import { startDiceEngine, useDiceEngine } from '@/composables/useDiceEngine'
import type { DieSpec } from '@/engine'

/** The real physics behind the engine's interface, without WebGL. */
vi.mock('@/engine', async (original) => {
  const { default: RAPIER } = await import('@dimforge/rapier3d-compat')
  const { DiceSimulation } = await import('@/engine/simulation')
  await RAPIER.init()
  class HeadlessEngine {
    readonly sim = new DiceSimulation()
    subscribe = () => () => {}
    setSpeed = () => {}
    setThrow = () => {}
    setMuted = () => {}
    attachViews = () => {}
    roll(dice: DieSpec[]) {
      return this.sim.roll(dice)
    }
    finishNow() {
      this.sim.finishNow()
    }
  }
  const engine = Promise.resolve(new HeadlessEngine())
  return { ...(await original<typeof import('@/engine')>()), getDiceEngine: () => engine }
})

it('really moves the dice of a roll finished without frames', async () => {
  setActivePinia(createPinia())
  startDiceEngine()
  const { engine, roll, finishNow } = useDiceEngine()
  await vi.waitFor(() => expect(engine.value).not.toBeNull())

  const seen = new Set<number>()
  for (let i = 0; i < 10; i++) {
    const values = roll(Array.from({ length: 3 }, () => ({ type: 'd20', color: '#ff0000' })))
    finishNow()
    for (const value of await values) seen.add(value)
  }
  // 30 dice that all show the face they started with would leave one single value.
  expect(seen.size).toBeGreaterThan(5)
})
