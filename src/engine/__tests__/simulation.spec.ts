import RAPIER from '@dimforge/rapier3d-compat'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { DiceSimulation } from '../simulation'
import { EngineBusyError, type DieSpec } from '../types'

beforeAll(async () => {
  await RAPIER.init()
})

afterEach(() => {
  vi.restoreAllMocks()
})

function spec(type: DieSpec['type']): DieSpec {
  return { type, color: '#ff0000' }
}

/** A reproducible Math.random (mulberry32). */
function seededRandom(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const STEP_BUDGET = 30 * 120

describe('DiceSimulation', () => {
  it('finishes a roll without frames and reports values in range', async () => {
    const sim = new DiceSimulation()
    const promise = sim.roll([spec('d6'), spec('d20')])
    expect(sim.rolling).toBe(true)

    sim.finishNow()

    const values = await promise
    expect(sim.rolling).toBe(false)
    expect(values).toHaveLength(2)
    expect(values[0]!).toBeGreaterThanOrEqual(1)
    expect(values[0]!).toBeLessThanOrEqual(6)
    expect(values[1]!).toBeGreaterThanOrEqual(1)
    expect(values[1]!).toBeLessThanOrEqual(20)
  })

  it('produces the same values as a step-driven roll with the same random source', async () => {
    vi.spyOn(Math, 'random').mockImplementation(seededRandom(42))
    const stepped = new DiceSimulation()
    const steppedPromise = stepped.roll([spec('d6'), spec('d6'), spec('d20')])
    let steps = 0
    while (stepped.rolling && steps < STEP_BUDGET) {
      stepped.step()
      steps++
    }
    expect(stepped.rolling).toBe(false)
    const steppedValues = await steppedPromise

    vi.spyOn(Math, 'random').mockImplementation(seededRandom(42))
    const finished = new DiceSimulation()
    const finishedPromise = finished.roll([spec('d6'), spec('d6'), spec('d20')])
    finished.finishNow()
    const finishedValues = await finishedPromise

    expect(finishedValues).toEqual(steppedValues)
  })

  it('resolves at the upper step limit even when the dice have not rested', async () => {
    const sim = new DiceSimulation({ maxFinishSteps: 5 })
    const promise = sim.roll([spec('d6')])

    sim.finishNow()

    const values = await promise
    expect(sim.rolling).toBe(false)
    expect(values).toHaveLength(1)
    expect(values[0]!).toBeGreaterThanOrEqual(1)
    expect(values[0]!).toBeLessThanOrEqual(6)
  })

  it('does nothing when no roll is running', () => {
    const sim = new DiceSimulation()
    expect(() => sim.finishNow()).not.toThrow()
  })

  it('rejects a second roll while one is running', async () => {
    const sim = new DiceSimulation()
    const first = sim.roll([spec('d6')])
    await expect(sim.roll([spec('d6')])).rejects.toBeInstanceOf(EngineBusyError)
    sim.finishNow()
    await first
  })

  it('rolls a W100 as tens die plus W10', async () => {
    const sim = new DiceSimulation()
    const promise = sim.roll([spec('d10tens'), spec('d10')])

    sim.finishNow()

    const [tens, ones] = await promise
    expect(tens!).toBeGreaterThanOrEqual(0)
    expect(tens!).toBeLessThanOrEqual(90)
    expect(tens! % 10).toBe(0)
    expect(ones!).toBeGreaterThanOrEqual(1)
    expect(ones!).toBeLessThanOrEqual(10)
  })

  it('reports collisions when stepping, but stays silent during finishNow', async () => {
    const loud = new DiceSimulation()
    let loudCount = 0
    loud.hooks.onCollision = () => {
      loudCount++
    }
    const loudPromise = loud.roll([spec('d6')])
    for (let i = 0; i < 600 && loud.rolling; i++) loud.step()
    expect(loud.rolling).toBe(false)
    await loudPromise
    expect(loudCount).toBeGreaterThan(0)

    const silent = new DiceSimulation()
    let silentCount = 0
    silent.hooks.onCollision = () => {
      silentCount++
    }
    const silentPromise = silent.roll([spec('d6')])
    silent.finishNow()
    await silentPromise
    expect(silentCount).toBe(0)
  })

  it('notifies when a roll starts and resolves', async () => {
    const sim = new DiceSimulation()
    const events: string[] = []
    sim.hooks.onChange = () => events.push(sim.rolling ? 'start' : 'end')

    const promise = sim.roll([spec('d6')])
    sim.finishNow()
    await promise

    expect(events).toEqual(['start', 'end'])
  })
})
