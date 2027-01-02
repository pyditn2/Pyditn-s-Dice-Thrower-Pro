import { isTauri } from '@tauri-apps/api/core'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'

import { useDiceEngine, waitForEngineIdle } from '@/composables/useDiceEngine'
import { characterDisplayName, newId, type Character } from '@/domain/character'
import { EngineBusyError, getDiceEngine, type DiceEngine } from '@/engine'
import { SessionLinkClient, type LinkStateInfo } from '@/link/client'
import {
  mapSegmentFaces,
  planThrows,
  roleColor,
  segmentLabels,
  segmentSpecs,
  type ThrowSegment,
} from '@/link/diceMapping'
import {
  applyCharacter,
  heroCharacterId,
  heroDiffers,
  loadHeroes,
  mergeHero,
  saveHero,
  type StoredHero,
} from '@/link/hero'
import {
  PairingHub,
  parsePairingLink,
  takeLocationRequest,
  type PairingRequest,
} from '@/link/pairing'
import type { LinkOutcome, LinkRoll, LinkSnapshot, OwnThrow, ThrowAnswer } from '@/link/protocol'
import { useCharacterStore } from '@/stores/characters'
import { useSettingsStore } from '@/stores/settings'

export type PanelPhase = 'waiting' | 'rolling' | 'done' | 'error'

export interface PanelState {
  roll: LinkRoll
  segments: ThrowSegment[]
  segmentIndex: number
  phase: PanelPhase
  values: { label: string; value: number }[] | null
  error: string | null
  outcome: LinkOutcome | null
  /** The server got an answer (values or error): a missing roll no longer cancels the panel. */
  terminal: boolean
  /** The server moved on (new roll or cancel): stop throwing and close. */
  superseded: boolean
}

/** After a change by the user, wait this long, then send the character if it differs. */
const SEND_DEBOUNCE_MS = 1500

/** Time to read the result of the user's own roll before the link's dice take the bowl. */
const OWN_RESULT_MS = 1500

/** No frame for this many checks in a row: the browser stopped drawing this window. */
const STALL_CHECK_MS = 500
const STALL_CHECKS = 3

/**
 * The Session Helper link: pairing, the roll panel and the hero sync. init() is called once
 * from App.vue; without a link nothing here makes a request or posts to the channel.
 */
export const useLinkStore = defineStore('link', () => {
  const characters = useCharacterStore()
  const settingsStore = useSettingsStore()
  const dice = useDiceEngine()

  const state = ref<LinkStateInfo>({
    status: 'idle',
    message: null,
    server: null,
    serverName: null,
    user: null,
  })
  const pairingQuestion = ref<PairingRequest | null>(null)
  const handedOver = ref(false)
  const connectError = ref<string | null>(null)
  const panel = ref<PanelState | null>(null)
  const heroId = ref<string | null>(null)
  /** The connected server takes the user's own rolls. */
  const takesThrows = ref(false)
  const table = ref<LinkSnapshot['table']>()
  /** What became of the user's last own roll at the table. */
  const tableNote = ref<ThrowAnswer | null>(null)

  const heroName = computed(() => {
    const character = characters.characters.find((c) => c.id === heroId.value)
    return character ? characterDisplayName(character) : null
  })

  const panelLabels = computed(() => {
    const current = panel.value
    if (!current) return []
    const segment = current.segments[current.segmentIndex]
    return segment ? segmentLabels(segment) : current.roll.dice.map((die) => die.label)
  })

  /** The roll id while the link's dice are thrown; the tabs clear their old result then. */
  const panelRollingId = computed(() => {
    const current = panel.value
    return current && (current.phase === 'rolling' || current.phase === 'done')
      ? current.roll.id
      : null
  })

  const client = new SessionLinkClient({
    hooks: {
      onSnapshot: (snapshot) => handleSnapshot(snapshot),
      onState: (info) => {
        state.value = info
        if (info.status === 'ended') {
          closePanel(true)
          resetHeroSync()
          resetTable()
        }
      },
    },
    label: isTauri() ? 'PDTP Desktop' : 'PDTP im Browser',
  })

  const hub = new PairingHub({
    onRequest: (request) => {
      pairingQuestion.value = request
    },
    onHandedOver: () => {
      handedOver.value = true
      try {
        window.close()
      } catch {
        // Not closable (e.g. not opened by script): the notice says it anyway.
      }
    },
  })

  let initialized = false
  const queue: PanelState[] = []
  /** The last roll taken from the server: closing its panel early must not throw it again. */
  let lastRollId: string | null = null
  let processing = false

  // --- hero sync state -----------------------------------------------------------------------------
  let heroKey: string | null = null
  let storedHero: StoredHero | null = null
  /** What the server last got from here for this hero; null when it has nothing to undo. */
  let lastSent: string | null = null
  let sendTimer: ReturnType<typeof setTimeout> | null = null
  /** The link's reset counter as last seen; null after a reload: the first value counts as seen. */
  let seenReset: number | null = null
  /** Linked characters the user deleted here; they stay deleted until the next connection. */
  const deletedIds = new Set<string>()
  let stopHeroWatch: (() => void) | null = null

  function init(): void {
    if (initialized) return
    initialized = true
    hub.start()
    const request = takeLocationRequest()
    if (request) hub.ask(request)
    client.resume()
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  function onVisibilityChange(): void {
    finishIfHidden()
  }

  /**
   * A hidden window gets no animation frames, so a running roll would never end. Finishes the
   * link's own roll, or the user's one the link is waiting for.
   */
  function finishIfHidden(): void {
    if (document.hidden && processing) dice.finishNow()
  }

  // --- connecting -----------------------------------------------------------------------------------

  async function connect(request: PairingRequest): Promise<void> {
    connectError.value = null
    const error = await client.connect(request.server, request.code)
    if (error) {
      connectError.value = error
      return
    }
    pairingQuestion.value = null
    closePanel(true)
    resetTable()
    deletedIds.clear()
    seenReset = 0
    resetHeroSync()
  }

  /** The Optionen flow: the click on "Verbinden" is the consent, so no question dialog here. */
  function connectFromInput(text: string): void {
    const request = parsePairingLink(text)
    if (!request) {
      connectError.value = 'Das ist kein gültiger Link (…#/verbinden?server=…&code=…).'
      return
    }
    void connect(request)
  }

  function acceptQuestion(): void {
    const request = pairingQuestion.value
    if (request) void connect(request)
  }

  function declineQuestion(): void {
    pairingQuestion.value = null
    connectError.value = null
  }

  async function disconnect(): Promise<void> {
    closePanel(true)
    resetHeroSync()
    resetTable()
    await client.disconnect()
  }

  // --- rolls -----------------------------------------------------------------------------------------

  function handleSnapshot(snapshot: LinkSnapshot): void {
    if (table.value?.id !== snapshot.table?.id) clearTableNote()
    table.value = snapshot.table
    takesThrows.value = snapshot.throws
    handleRoll(snapshot)
    handleHero(snapshot)
  }

  function handleRoll(snapshot: LinkSnapshot): void {
    const current = panel.value
    if (snapshot.outcome && current && snapshot.outcome.rollId === current.roll.id) {
      current.outcome = snapshot.outcome
    }
    const roll = snapshot.roll
    if (roll) {
      // A new roll: the old panel closes at once.
      if (roll.id !== lastRollId) openRoll(roll)
      return
    }
    // No open roll on the server: one we have not answered yet was cancelled.
    if (current && !current.terminal) {
      current.superseded = true
      panel.value = null
    }
  }

  /** Shows the panel; the returned object is the reactive one, so later changes reach it. */
  function show(state: PanelState): PanelState {
    panel.value = state
    return panel.value
  }

  function openRoll(roll: LinkRoll): void {
    lastRollId = roll.id
    const previous = panel.value
    if (previous) previous.superseded = true
    const plan = planThrows(roll.dice, (die) => roleColor(settingsStore.settings, die))
    if (!plan.ok) {
      const failed = show({
        roll,
        segments: [],
        segmentIndex: 0,
        phase: 'error',
        values: null,
        error: plan.error,
        outcome: null,
        terminal: false,
        superseded: false,
      })
      void answerError(failed, plan.error)
      return
    }
    const opened = show({
      roll,
      segments: plan.plan.segments,
      segmentIndex: 0,
      phase: 'waiting',
      values: null,
      error: null,
      outcome: null,
      terminal: false,
      superseded: false,
    })
    queue.push(opened)
    void processQueue()
  }

  async function answerError(state: PanelState, message: string): Promise<void> {
    // Before the post: the snapshot without this roll may arrive earlier than the post's answer.
    state.terminal = true
    await client.postRoll(state.roll.id, { error: message })
  }

  /**
   * A covered or background window may stop drawing without being called hidden. Then a roll
   * would hang as well, so it is finished once no frame came for a while.
   */
  function watchForStall(): () => void {
    let last = dice.frames()
    let still = 0
    const timer = setInterval(() => {
      const frames = dice.frames()
      still = dice.rolling.value && frames === last ? still + 1 : 0
      last = frames
      if (still >= STALL_CHECKS) dice.finishNow()
    }, STALL_CHECK_MS)
    return () => clearInterval(timer)
  }

  async function processQueue(): Promise<void> {
    if (processing) return
    processing = true
    const stopWatching = watchForStall()
    try {
      while (queue.length > 0) {
        const next = queue.shift()!
        if (next.superseded) continue
        await throwRoll(next)
      }
    } finally {
      stopWatching()
      processing = false
    }
  }

  async function throwRoll(state: PanelState): Promise<void> {
    // The user's own roll comes first: wait until the engine is free.
    finishIfHidden()
    if (dice.rolling.value) {
      await waitForEngineIdle()
      if (!document.hidden) await new Promise((resolve) => setTimeout(resolve, OWN_RESULT_MS))
    }
    if (state.superseded) return

    let engine: DiceEngine
    try {
      engine = await getDiceEngine()
    } catch {
      state.phase = 'error'
      state.error = 'Die 3D-Würfel konnten nicht gestartet werden (WebGL nicht verfügbar?).'
      await answerError(state, state.error)
      return
    }

    const rolling = await client.postRoll(state.roll.id, { status: 'rolling' })
    if (rolling === 'ended') return
    if (rolling === 'conflict') {
      // The roll is gone (replaced or cancelled in the meantime).
      state.terminal = true
      state.superseded = true
      if (panel.value === state) panel.value = null
      return
    }
    if (state.superseded) return

    state.phase = 'rolling'
    const values: number[] = []
    for (let index = 0; index < state.segments.length; index++) {
      const segment = state.segments[index]!
      state.segmentIndex = index
      let faces: number[]
      for (;;) {
        try {
          const promise = engine.roll(segmentSpecs(segment))
          // Hidden at the start: finish without frames right away.
          finishIfHidden()
          faces = await promise
          break
        } catch (error) {
          if (error instanceof EngineBusyError) {
            // The user started an own roll in between: wait, then throw.
            finishIfHidden()
            await waitForEngineIdle()
            continue
          }
          throw error
        }
      }
      if (state.superseded) return
      values.push(...mapSegmentFaces(segment, faces))
    }

    state.values = state.roll.dice.map((die, index) => ({
      label: die.label,
      value: values[index] ?? 0,
    }))
    state.phase = 'done'
    // Before the post, as in answerError: this roll is answered, not cancelled.
    state.terminal = true
    await client.postRoll(state.roll.id, { values })
  }

  function closePanel(markSuperseded = false): void {
    if (panel.value && markSuperseded) panel.value.superseded = true
    panel.value = null
  }

  // --- own rolls, shown at the table -------------------------------------------------------------------

  /** Sent one after the other: damage must not arrive before its attack. */
  let sending: Promise<void> = Promise.resolve()
  let noteFor: string | null = null

  function resetTable(): void {
    table.value = undefined
    takesThrows.value = false
    clearTableNote()
  }

  function clearTableNote(): void {
    tableNote.value = null
    noteFor = null
  }

  /** Whether the user's checks with this character, or free rolls, go to the table right now. */
  function shares(what: 'checks' | 'freeRolls', characterId: string | null = null): boolean {
    if (table.value === null || !takesThrows.value || !settingsStore.settings.share[what])
      return false
    return what === 'freeRolls' || (characterId !== null && characterId === heroId.value)
  }

  /** Capture the displayed destination before the dice start moving. */
  function destination() {
    return { session_id: table.value?.id, hero: heroId.value, server: state.value.server }
  }

  /** Sends a roll the user made here. Returns its id, for the damage that may follow. */
  function shareThrow(own: OwnThrow, target = destination()): string {
    const id = newId()
    const key = heroKey
    const unchanged = () =>
      takesThrows.value &&
      table.value !== null &&
      target.session_id === table.value?.id &&
      target.hero === heroId.value &&
      target.server === state.value.server
    noteFor = id
    tableNote.value = null
    sending = sending.then(async () => {
      if (!unchanged()) {
        if (noteFor === id)
          tableNote.value = {
            shown: false,
            text: 'Der Spieltisch hat gewechselt. Der Wurf bleibt in PDTP.',
            tone: 'neutral',
          }
        return
      }
      const answer = await client.postThrow(id, key, { ...own, session_id: target.session_id })
      // A later roll has its own note.
      if (answer && noteFor === id) tableNote.value = answer
    })
    return id
  }

  // --- hero ------------------------------------------------------------------------------------------

  function resetHeroSync(): void {
    stopHeroWatch?.()
    stopHeroWatch = null
    if (sendTimer) clearTimeout(sendTimer)
    sendTimer = null
    heroKey = null
    storedHero = null
    lastSent = null
    heroId.value = null
  }

  function handleHero(snapshot: LinkSnapshot): void {
    const server = state.value.server
    if (!server) return
    // The user rejected PDTP's changes in the Session Helper: its values count again.
    const rejected = seenReset !== null && snapshot.reset > seenReset
    seenReset = snapshot.reset
    const hero = snapshot.hero
    if (!hero) {
      // No hero linked on the server: unmark and stop syncing. The character stays a normal one.
      if (heroId.value !== null) resetHeroSync()
      return
    }
    const id = heroCharacterId(server, hero.key)
    if (heroKey !== hero.key || heroId.value !== id) {
      resetHeroSync()
      heroKey = hero.key
      heroId.value = id
      storedHero = loadHeroes(window.localStorage)[id] ?? null
      startHeroWatch(id)
    }
    // Without values the revision is the one we have: then only a rejection changes anything.
    const remote = hero.character ?? (rejected ? (storedHero?.base ?? null) : null)
    if (!remote) return
    const local = characters.characters.find((c) => c.id === id)
    if (!local) {
      if (deletedIds.has(id)) return // Stays deleted until the next connection.
      // New here: create it from the server values and select it.
      const created = structuredClone(remote)
      created.id = id
      storedHero = { rev: hero.rev, base: remote }
      saveHero(window.localStorage, id, storedHero)
      characters.characters.push(created)
      characters.select(id)
      return
    }
    // Later values: update in place, without changing the selection.
    const merged = mergeHero(local, storedHero?.base ?? remote, remote, { forceRemote: rejected })
    applyCharacter(local, merged)
    storedHero = { rev: hero.rev, base: remote }
    saveHero(window.localStorage, id, storedHero)
  }

  function startHeroWatch(id: string): void {
    stopHeroWatch?.()
    stopHeroWatch = watch(
      () => characters.characters.find((c) => c.id === id),
      (character) => {
        if (!character) {
          // The user deleted the linked character: it stays deleted until the next connection.
          deletedIds.add(id)
          if (sendTimer) clearTimeout(sendTimer)
          sendTimer = null
          return
        }
        scheduleSend()
      },
      { deep: true },
    )
  }

  function scheduleSend(): void {
    if (sendTimer) clearTimeout(sendTimer)
    sendTimer = setTimeout(() => {
      sendTimer = null
      void checkSend()
    }, SEND_DEBOUNCE_MS)
  }

  async function checkSend(): Promise<void> {
    const id = heroId.value
    const key = heroKey
    if (!id || !key || !storedHero || deletedIds.has(id)) return
    const local = characters.characters.find((c) => c.id === id)
    if (!local) return
    // Only the hero of the current link is ever sent, with the id the server knows.
    const message = JSON.stringify({ ...local, id: storedHero.base.id })
    const differs = heroDiffers(local, storedHero.base)
    // Every new state that differs, and once more when nothing differs any longer.
    if (differs ? message === lastSent : lastSent === null) return
    const result = await client.postHero(key, JSON.parse(message) as Character)
    if (result === 'ok' && heroKey === key) lastSent = differs ? message : null
  }

  return {
    state,
    pairingQuestion,
    handedOver,
    connectError,
    panel,
    panelLabels,
    panelRollingId,
    heroId,
    heroName,
    takesThrows,
    destination,
    table,
    tableNote,
    shares,
    shareThrow,
    clearTableNote,
    init,
    connect,
    connectFromInput,
    acceptQuestion,
    declineQuestion,
    disconnect,
    closePanel,
  }
})
