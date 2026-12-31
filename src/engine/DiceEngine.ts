import RAPIER from '@dimforge/rapier3d-compat'
import * as THREE from 'three'

import type { ThrowSettings } from '@/persistence/schema'
import { CollisionAudio } from './audio'
import { DieCamera } from './cameras'
import { PHYSICS, SETTLE } from './constants'
import { createDieMesh, disposeDieMesh } from './dice'
import { addLights, createBowl, createStarrySky, loadTable } from './scene'
import { DiceSimulation } from './simulation'
import { EngineBusyError, type DieSpec, type EngineState } from './types'

const MAX_PIXEL_RATIO = 2

export class DiceEngine {
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly sim: DiceSimulation
  private readonly audio: CollisionAudio
  private meshes: THREE.Mesh[] = []
  private cameras: DieCamera[] = [new DieCamera(0, 1)]
  private views: HTMLCanvasElement[] = []
  private readonly contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>()
  private readonly listeners = new Set<(state: EngineState) => void>()
  private accumulator = 0
  private lastFrame = 0
  private frameHandle = 0
  private speed = 1

  /** Loads the physics engine (WASM) and builds the scene. */
  static async create(baseUrl: string): Promise<DiceEngine> {
    await RAPIER.init()
    return new DiceEngine(baseUrl)
  }

  private constructor(baseUrl: string) {
    // WebKitGTK (Linux desktop app) struggles with antialiasing and soft shadows.
    const isLinux = /linux/i.test(navigator.userAgent) && !/android/i.test(navigator.userAgent)
    this.renderer = new THREE.WebGLRenderer({
      antialias: !isLinux,
      powerPreference: 'high-performance',
    })
    this.renderer.setPixelRatio(1)
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = isLinux ? THREE.BasicShadowMap : THREE.PCFShadowMap
    this.renderer.shadowMap.autoUpdate = false

    this.sim = new DiceSimulation()
    this.sim.hooks.onCollision = (handle1, handle2) => this.onCollision(handle1, handle2)
    this.sim.hooks.onChange = () => this.emit()
    this.audio = new CollisionAudio(baseUrl)

    this.scene.background = createStarrySky()
    addLights(this.scene)
    createBowl(this.scene)
    loadTable(this.scene, baseUrl)
  }

  // --- settings & state ----------------------------------------------------------------------------

  setSpeed(speed: number): void {
    this.speed = speed
  }

  setThrow(settings: ThrowSettings): void {
    this.sim.setThrow(settings)
  }

  setMuted(muted: boolean): void {
    this.audio.muted = muted
  }

  get state(): EngineState {
    return { rolling: this.sim.rolling, viewCount: Math.max(1, this.sim.dice.length) }
  }

  subscribe(listener: (state: EngineState) => void): () => void {
    this.listeners.add(listener)
    listener(this.state)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    const state = this.state
    for (const listener of this.listeners) listener(state)
  }

  /** Canvases to show the dice in, one per die. Pass [] when the views go away. */
  attachViews(canvases: HTMLCanvasElement[]): void {
    this.views = canvases
    this.ensureLoop()
  }

  resetCameras(): void {
    for (const camera of this.cameras) camera.reset()
  }

  // --- rolling -------------------------------------------------------------------------------------

  /** Throws the dice and resolves with the values they show once they all rest. */
  roll(specs: DieSpec[]): Promise<number[]> {
    if (this.sim.rolling) return Promise.reject(new EngineBusyError())
    void this.audio.unlock()

    this.clearMeshes()
    while (this.cameras.length < specs.length) {
      this.cameras.push(new DieCamera(this.cameras.length, specs.length))
    }
    this.cameras.length = Math.max(1, specs.length)

    const result = this.sim.roll(specs)
    this.sim.dice.forEach((die, index) => {
      const mesh = createDieMesh(die.spec.type, die.spec.color)
      this.scene.add(mesh)
      this.meshes.push(mesh)
      this.cameras[index]!.follow()
    })

    this.emit()
    this.ensureLoop()
    return result
  }

  /**
   * Finishes the running roll without animation frames: the same physics steps in a loop,
   * silently. For rolls that run while the document is hidden and gets no frames.
   */
  finishNow(): void {
    this.sim.finishNow()
  }

  private clearMeshes(): void {
    for (const mesh of this.meshes) disposeDieMesh(mesh)
    this.meshes = []
  }

  private onCollision(handle1: number, handle2: number): void {
    const b1 = this.sim.world.getCollider(handle1)?.parent()
    const b2 = this.sim.world.getCollider(handle2)?.parent()
    if (!b1 || !b2) return
    const v1 = b1.linvel()
    const v2 = b2.linvel()
    const speed = Math.hypot(v1.x - v2.x, v1.y - v2.y, v1.z - v2.z)
    this.audio.collision(speed, b1.isFixed() || b2.isFixed())
  }

  // --- frame loop ----------------------------------------------------------------------------------

  private ensureLoop(): void {
    if (this.frameHandle || (!this.sim.rolling && this.views.length === 0)) return
    this.lastFrame = performance.now()
    this.frameHandle = requestAnimationFrame(this.frame)
  }

  /** Frames drawn so far. Stands still when the browser stops drawing this window. */
  frames = 0

  private readonly frame = (time: number): void => {
    this.frames++
    const dt = Math.min(Math.max(0, (time - this.lastFrame) / 1000), PHYSICS.maxFrameTime)
    this.lastFrame = time

    this.accumulator += dt * this.speed
    let steps = 0
    while (this.accumulator >= PHYSICS.timestep && steps < PHYSICS.maxStepsPerFrame) {
      this.sim.step()
      this.accumulator -= PHYSICS.timestep
      steps++
    }
    if (steps === PHYSICS.maxStepsPerFrame) this.accumulator = 0

    const alpha = this.accumulator / PHYSICS.timestep
    this.sim.dice.forEach((die, index) => {
      const mesh = this.meshes[index]
      if (!mesh) return
      mesh.position.lerpVectors(die.previous.position, die.current.position, alpha)
      mesh.quaternion.slerpQuaternions(die.previous.rotation, die.current.rotation, alpha)
    })

    const now = performance.now()
    this.cameras.forEach((camera, i) => {
      const die = this.sim.dice[i]
      if (die && die.restTime >= SETTLE.holdTime) camera.settled(now)
      camera.update(dt, this.meshes[i])
    })

    this.render()

    if (this.sim.rolling || this.views.length > 0) {
      this.frameHandle = requestAnimationFrame(this.frame)
    } else {
      this.frameHandle = 0
    }
  }

  private render(): void {
    const first = this.views[0]
    if (!first) return
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO)
    const width = Math.max(1, Math.round(first.clientWidth * dpr))
    const height = Math.max(1, Math.round(first.clientHeight * dpr))
    const size = this.renderer.getSize(new THREE.Vector2())
    if (size.x !== width || size.y !== height) this.renderer.setSize(width, height, false)

    this.renderer.shadowMap.needsUpdate = true
    this.views.forEach((view, i) => {
      const camera = this.cameras[i]?.camera
      if (!camera) return
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      this.renderer.render(this.scene, camera)
      this.renderer.shadowMap.needsUpdate = false

      if (view.width !== width || view.height !== height) {
        view.width = width
        view.height = height
      }
      let ctx = this.contexts.get(view)
      if (!ctx) {
        ctx = view.getContext('2d')!
        this.contexts.set(view, ctx)
      }
      ctx.drawImage(this.renderer.domElement, 0, 0)
    })
  }
}
