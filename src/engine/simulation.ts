import RAPIER from '@dimforge/rapier3d-compat'
import * as THREE from 'three'

import type { ThrowSettings } from '@/persistence/schema'
import { BOWL, DIE_BODY, FINISH_NOW, PHYSICS, SETTLE, THROW } from './constants'
import { dieModel, readTopFace } from './dice'
import { EngineBusyError, type DieSpec, type DieType } from './types'

export interface Pose {
  position: THREE.Vector3
  rotation: THREE.Quaternion
}

/** A die in the simulation: its spec, physics body and the last two poses. */
export interface SimDie {
  spec: DieSpec
  body: RAPIER.RigidBody
  previous: Pose
  current: Pose
  /** Simulated seconds the die has been below the settle threshold. */
  restTime: number
}

interface PendingRoll {
  resolve: (values: number[]) => void
  elapsed: number
  nudged: boolean
}

export interface SimulationHooks {
  /** A collision started; the engine turns it into sound. Silent while finishing without frames. */
  onCollision?: (handle1: number, handle2: number) => void
  /** The roll state changed (started or resolved); the engine re-emits its state. */
  onChange?: () => void
}

function pose(body: RAPIER.RigidBody, target?: Pose): Pose {
  const t = body.translation()
  const r = body.rotation()
  const p = target ?? { position: new THREE.Vector3(), rotation: new THREE.Quaternion() }
  p.position.set(t.x, t.y, t.z)
  p.rotation.set(r.x, r.y, r.z, r.w)
  return p
}

function isResting(body: RAPIER.RigidBody): boolean {
  if (body.isSleeping()) return true
  const v = body.linvel()
  const w = body.angvel()
  const limit = SETTLE.velocityThreshold
  return [v.x, v.y, v.z, w.x, w.y, w.z].every((c) => Math.abs(c) < limit)
}

export interface BowlWall {
  quad: [number, number, number][]
  /** Outward offset that thickens the wall, as (x, z). */
  mid: { x: number; y: number }
}

export interface BowlShape {
  base: { x: number; y: number }[]
  top: { x: number; y: number }[]
  walls: BowlWall[]
}

/** The bowl's geometry, shared by the physics colliders and the visible meshes. */
export function bowlShape(): BowlShape {
  const corner = (radius: number, i: number) => {
    const angle = (i * Math.PI) / 3
    return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) }
  }
  const base = Array.from({ length: 6 }, (_, i) => corner(BOWL.floorRadius, i))
  const top = Array.from({ length: 6 }, (_, i) => corner(BOWL.topRadius, i))
  const walls = base.map((b, i) => {
    const j = (i + 1) % 6
    const b2 = base[j]!
    const t = top[i]!
    const t2 = top[j]!
    const quad: [number, number, number][] = [
      [b.x, 0, b.y],
      [b2.x, 0, b2.y],
      [t.x, BOWL.wallHeight, t.y],
      [t2.x, BOWL.wallHeight, t2.y],
    ]
    const mx = b.x + b2.x
    const my = b.y + b2.y
    const length = Math.hypot(mx, my) || 1
    const mid = { x: (mx / length) * BOWL.wallThickness, y: (my / length) * BOWL.wallThickness }
    return { quad, mid }
  })
  return { base, top, walls }
}

/** The bowl's colliders (floor fan and six wall hulls) in a physics world. */
export function createBowlPhysics(world: RAPIER.World): void {
  const { base, walls } = bowlShape()
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())

  // Floor: a triangle fan around the centre.
  const floorVertices = new Float32Array([0, 0, 0, ...base.flatMap((v) => [v.x, 0, v.y])])
  const floorIndices = new Uint32Array(base.flatMap((_, i) => [0, i + 1, ((i + 1) % 6) + 1]))
  world.createCollider(
    RAPIER.ColliderDesc.trimesh(floorVertices, floorIndices)
      .setRestitution(BOWL.floor.restitution)
      .setFriction(BOWL.floor.friction),
    body,
  )

  // Walls: sloped quads, thickened outwards along each wall's horizontal normal.
  for (const wall of walls) {
    const hull = new Float32Array(
      wall.quad.flatMap(([x, y, z]) => [x, y, z, x + wall.mid.x, y, z + wall.mid.y]),
    )
    world.createCollider(
      RAPIER.ColliderDesc.convexHull(hull)!
        .setRestitution(BOWL.wall.restitution)
        .setFriction(BOWL.wall.friction),
      body,
    )
  }
}

/**
 * The physics part of the dice engine: bowl, dice bodies and the roll lifecycle. No rendering,
 * no sound, no cameras — it runs headless (tests) and can finish a roll without animation
 * frames, which a hidden or minimised window never gets.
 */
export class DiceSimulation {
  readonly world: RAPIER.World
  readonly dice: SimDie[] = []
  hooks: SimulationHooks = {}
  private readonly events = new RAPIER.EventQueue(true)
  private pending: PendingRoll | null = null
  private throwSettings: ThrowSettings = { angle: 0, distance: 10, strength: 15 }
  private silent = false
  private readonly maxFinishSteps: number

  constructor(options: { maxFinishSteps?: number } = {}) {
    this.world = new RAPIER.World({ x: 0, y: PHYSICS.gravity, z: 0 })
    this.world.timestep = PHYSICS.timestep
    createBowlPhysics(this.world)
    this.maxFinishSteps = options.maxFinishSteps ?? FINISH_NOW.maxSteps
  }

  get rolling(): boolean {
    return this.pending !== null
  }

  setThrow(settings: ThrowSettings): void {
    this.throwSettings = { ...settings }
  }

  /** Throws the dice and resolves with the values they show once they all rest. */
  roll(specs: DieSpec[]): Promise<number[]> {
    if (this.pending) return Promise.reject(new EngineBusyError())
    this.clearDice()
    specs.forEach((spec, index) => {
      const body = this.createBody(spec.type)
      this.throwDie(body, index, specs.length)
      const current = pose(body)
      this.dice.push({
        spec,
        body,
        current,
        previous: { position: current.position.clone(), rotation: current.rotation.clone() },
        restTime: 0,
      })
    })
    const result = new Promise<number[]>((resolve) => {
      this.pending = { resolve, elapsed: 0, nudged: false }
    })
    this.hooks.onChange?.()
    return result
  }

  /**
   * Finishes the running roll without animation frames: the same physics steps in a loop,
   * silently (no collision sounds), with an upper limit. The faces are read exactly like in
   * a frame-driven roll; if the limit is reached first, the faces as they lie are taken.
   */
  finishNow(): void {
    if (!this.pending) return
    this.silent = true
    try {
      let steps = 0
      while (this.pending && steps < this.maxFinishSteps) {
        this.step()
        steps++
      }
      const pending = this.pending
      if (pending) {
        this.pending = null
        pending.resolve(
          this.dice.map((die) => readTopFace(die.spec.type, die.current.rotation).value),
        )
        this.hooks.onChange?.()
      }
    } finally {
      this.silent = false
    }
  }

  /** Advances the physics by one step. The engine's frame loop calls this per accumulated step. */
  step(): void {
    for (const die of this.dice) {
      die.previous.position.copy(die.current.position)
      die.previous.rotation.copy(die.current.rotation)
    }
    this.world.step(this.events)
    this.events.drainCollisionEvents((h1, h2, started) => {
      if (started && !this.silent) this.hooks.onCollision?.(h1, h2)
    })

    this.dice.forEach((die, index) => {
      pose(die.body, die.current)
      if (die.current.position.y < SETTLE.fallOutY) {
        this.throwDie(die.body, index, this.dice.length)
        pose(die.body, die.current)
        die.previous.position.copy(die.current.position)
        die.previous.rotation.copy(die.current.rotation)
      }
      die.restTime = isResting(die.body) ? die.restTime + PHYSICS.timestep : 0
    })

    if (this.pending) this.checkRoll(this.pending)
  }

  private createBody(type: DieType): RAPIER.RigidBody {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setLinearDamping(DIE_BODY.linearDamping)
        .setAngularDamping(DIE_BODY.angularDamping)
        .setCcdEnabled(true),
    )
    this.world.createCollider(
      RAPIER.ColliderDesc.convexHull(dieModel(type).hullPoints)!
        .setRestitution(DIE_BODY.restitution)
        .setFriction(DIE_BODY.friction)
        .setDensity(DIE_BODY.density)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
      body,
    )
    return body
  }

  /** Places a die at the configured throw position and gives it its throw velocity. */
  private throwDie(body: RAPIER.RigidBody, index: number, count: number): void {
    const { angle, distance, strength } = this.throwSettings
    const a = (angle * Math.PI) / 180
    const spread = (index - (count - 1) / 2) * THROW.diceSpacing
    const position = {
      x: distance * Math.cos(a) + spread * Math.cos(a + Math.PI / 2),
      y: THROW.baseHeight + Math.random() * THROW.heightJitter,
      z: distance * Math.sin(a) + spread * Math.sin(a + Math.PI / 2),
    }
    const jitter = () => (Math.random() * 2 - 1) * THROW.velocityJitter
    const spin = () => (Math.random() * 2 - 1) * THROW.maxAngularVelocity
    body.setTranslation(position, true)
    body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true)
    body.setLinvel(
      {
        x: -strength * Math.cos(a) + jitter(),
        y: THROW.upwardVelocity,
        z: -strength * Math.sin(a) + jitter(),
      },
      true,
    )
    body.setAngvel({ x: spin(), y: spin(), z: spin() }, true)
  }

  private nudge(body: RAPIER.RigidBody): void {
    const mass = body.mass()
    const r = () => (Math.random() * 2 - 1) * mass
    body.applyImpulse({ x: r() * 0.5, y: mass * 3, z: r() * 0.5 }, true)
    body.applyTorqueImpulse({ x: r() * 0.3, y: r() * 0.3, z: r() * 0.3 }, true)
  }

  private clearDice(): void {
    for (const die of this.dice) this.world.removeRigidBody(die.body)
    this.dice.length = 0
  }

  private checkRoll(pending: PendingRoll): void {
    pending.elapsed += PHYSICS.timestep
    const resting = this.dice.map((d) => d.restTime >= SETTLE.holdTime)

    if (resting.every(Boolean)) {
      const faces = this.dice.map((d) => readTopFace(d.spec.type, d.current.rotation))
      const leaning = faces.map((f) => f.flatness < SETTLE.flatThreshold)
      if (!leaning.some(Boolean)) {
        this.pending = null
        pending.resolve(faces.map((f) => f.value))
        this.hooks.onChange?.()
        return
      }
      this.dice.forEach((die, i) => {
        if (leaning[i]) {
          this.nudge(die.body)
          die.restTime = 0
        }
      })
    }

    if (pending.elapsed > SETTLE.rethrowAfter) {
      this.dice.forEach((die, i) => {
        if (!resting[i]) this.throwDie(die.body, i, this.dice.length)
      })
      pending.elapsed = 0
      pending.nudged = false
    } else if (pending.elapsed > SETTLE.nudgeAfter && !pending.nudged) {
      this.dice.forEach((die, i) => {
        if (!resting[i]) this.nudge(die.body)
      })
      pending.nudged = true
    }
  }
}
