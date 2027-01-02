import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'

import { createCharacter } from '@/domain/character'
import type { OwnThrow } from '@/link/protocol'
import { useCharacterStore } from '@/stores/characters'
import { useLinkStore } from '@/stores/link'
import { getInitialState } from '@/stores/persisted'
import { useSettingsStore } from '@/stores/settings'
import ChecksView from '../ChecksView.vue'
import FreeRollView from '../FreeRollView.vue'

/** What the dice show next. */
const dice = vi.hoisted(() => ({ next: [] as number[][] }))

vi.mock('@/composables/useDiceEngine', () => ({
  useDiceEngine: () => ({
    roll: () => Promise.resolve(dice.next.shift()!),
    rolling: ref(false),
    resetCameras: () => {},
    finishNow: () => {},
    frames: () => 0,
  }),
  waitForEngineIdle: () => Promise.resolve(),
}))

const stubs = {
  DiceStage: defineComponent({ name: 'DiceStage', props: ['labels'], template: '<div />' }),
}

let sent: OwnThrow[]

function setup() {
  const characters = useCharacterStore()
  const hero = createCharacter('hero-3')
  hero.info.name = 'Testheld'
  const sword = {
    id: 'hero-3-w-1',
    name: 'Schwert',
    type: 'Schwerter',
    notes: '',
    at: 12,
    pa: 6,
    atBonus: 0,
    paBonus: 0,
    damage: { count: 1, sides: 6, modifier: 3 },
  }
  hero.weapons.push(sword as (typeof hero.weapons)[number])
  const other = createCharacter('other')
  characters.characters.push(hero, other)
  characters.select('hero-3')
  const link = useLinkStore()
  link.heroId = 'hero-3'
  link.takesThrows = true
  let ids = 0
  vi.spyOn(link, 'shareThrow').mockImplementation((own) => {
    sent.push(own)
    return `throw-${++ids}`
  })
  return { characters, link, settings: useSettingsStore().settings }
}

const click = async (wrapper: ReturnType<typeof mount>, text: string) => {
  await wrapper
    .findAll('button')
    .find((button) => button.text().startsWith(text))!
    .trigger('click')
  await flushPromises()
}

beforeEach(() => {
  localStorage.clear()
  getInitialState().characters.characters.length = 0
  getInitialState().settings.share = { checks: true, freeRolls: false }
  setActivePinia(createPinia())
  sent = []
  dice.next = []
})

describe('checks at the table', () => {
  it('sends attribute and talent checks of the linked hero', async () => {
    setup()
    const wrapper = mount(ChecksView, { global: { stubs } })
    dice.next = [[7], [3, 4, 5]]
    await wrapper.find('.modifier input').setValue(-2)
    await click(wrapper, 'Würfeln')
    await click(wrapper, 'Talentprobe')
    await click(wrapper, 'Würfeln')
    expect(sent).toEqual([
      { kind: 'attribute', attribute: 'MU', modifier: -2, values: [7] },
      expect.objectContaining({ kind: 'talent', modifier: 0, values: [3, 4, 5] }),
    ])
  })

  it('sends damage and the critical die with the id of their attack', async () => {
    setup()
    const wrapper = mount(ChecksView, { global: { stubs } })
    await click(wrapper, 'Kampfprobe')
    ;(wrapper.vm as unknown as { weaponId: string }).weaponId = 'hero-3-w-1'
    await flushPromises()
    dice.next = [[1], [4], [6]]
    await click(wrapper, 'Würfeln')
    await click(wrapper, 'Schaden würfeln')
    await click(wrapper, 'Kritischen Schaden würfeln')
    expect(sent).toEqual([
      { kind: 'attack', weapon: 'hero-3-w-1', modifier: 0, values: [1] },
      { kind: 'damage', weapon: 'hero-3-w-1', attack: 'throw-1', modifier: 0, values: [4] },
      { kind: 'critical', attack: 'throw-1', values: [6] },
    ])
  })

  it('keeps rolls here: another character, switched off, or a server that takes none', async () => {
    const { characters, link, settings } = setup()
    const wrapper = mount(ChecksView, { global: { stubs } })
    dice.next = [[7], [7], [7]]
    characters.select('other')
    await flushPromises()
    expect(wrapper.text()).toContain('nur Proben von Testheld')
    await click(wrapper, 'Würfeln')
    characters.select('hero-3')
    settings.share.checks = false
    await flushPromises()
    await click(wrapper, 'Würfeln')
    settings.share.checks = true
    link.takesThrows = false
    await flushPromises()
    expect(wrapper.text()).not.toContain('Am Spieltisch')
    await click(wrapper, 'Würfeln')
    expect(sent).toEqual([])
  })

  it('names the destination and switches to private when it disappears', async () => {
    const { link } = setup()
    link.table = { id: 12, name: 'Die Furt', status: 'running' }
    const wrapper = mount(ChecksView, { global: { stubs } })
    expect(wrapper.find('.destination').text()).toContain('Am Tisch · Testheld · Die Furt')
    await wrapper.find('.table-share input').setValue(false)
    expect(wrapper.find('.destination').text()).toContain('Privat')
    await wrapper.find('.table-share input').setValue(true)
    link.table = null
    await flushPromises()
    expect(wrapper.find('.table-share').text()).toContain('Privat')
    dice.next = [[7]]
    await click(wrapper, 'Würfeln')
    expect(sent).toEqual([])
  })

  it('shows what became of the roll at the table', async () => {
    const { link } = setup()
    const wrapper = mount(ChecksView, { global: { stubs } })
    link.tableNote = { shown: true, text: 'Daneben (12 gegen 11)', tone: 'bad' }
    await flushPromises()
    expect(wrapper.find('.note.bad').text()).toBe('Am Spieltisch zählt: Daneben (12 gegen 11)')
  })
})

describe('free rolls at the table', () => {
  it('sends them only when switched on', async () => {
    const { settings } = setup()
    const wrapper = mount(FreeRollView, { global: { stubs } })
    dice.next = [[11], [12]]
    await click(wrapper, 'Würfeln')
    expect(sent).toEqual([])
    settings.share.freeRolls = true
    await click(wrapper, 'Würfeln')
    expect(sent).toEqual([{ kind: 'free', sides: [20], values: [12] }])
  })
})
