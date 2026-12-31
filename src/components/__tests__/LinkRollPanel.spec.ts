import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'

import type { LinkOutcome } from '@/link/protocol'
import LinkRollPanel from '../LinkRollPanel.vue'

const DiceStageStub = defineComponent({
  name: 'DiceStage',
  props: ['labels', 'viewLayer'],
  template: '<div class="dice-stage-stub">{{ labels?.join(",") }}|{{ viewLayer }}</div>',
})

function outcome(tone: LinkOutcome['tone'], text = 'Geschafft'): LinkOutcome {
  return { rollId: 'r1', tone, text }
}

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(LinkRollPanel, {
    props: {
      rollId: 'r1',
      title: 'Klettern',
      subtitle: 'Testheld',
      labels: ['MU', 'GE', 'KK'],
      phase: 'done',
      values: [
        { label: 'MU', value: 12 },
        { label: 'GE', value: 14 },
        { label: 'KK', value: 9 },
      ],
      outcome: null,
      error: null,
      ...props,
    },
    global: { stubs: { DiceStage: DiceStageStub } },
  })
}

describe('LinkRollPanel', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('renders title, subtitle, values and the dice stage on its own layer', () => {
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('Klettern')
    expect(wrapper.text()).toContain('Testheld')
    expect(wrapper.text()).toContain('MU')
    expect(wrapper.text()).toContain('12')
    const stage = wrapper.find('.dice-stage-stub')
    expect(stage.exists()).toBe(true)
    expect(stage.text()).toBe('MU,GE,KK|1')
  })

  it('shows a hint and no dice stage while waiting', () => {
    const wrapper = mountPanel({ phase: 'waiting', values: null })
    expect(wrapper.text()).toContain('Gleich wird gewürfelt')
    expect(wrapper.find('.dice-stage-stub').exists()).toBe(false)
  })

  it('renders the outcome text with its tone as a class', async () => {
    const wrapper = mountPanel({ outcome: outcome('good') })
    expect(wrapper.find('.outcome.tone-good').text()).toBe('Geschafft')
    await wrapper.setProps({ outcome: outcome('bad', 'Daneben') })
    expect(wrapper.find('.outcome.tone-bad').text()).toBe('Daneben')
    await wrapper.setProps({ outcome: outcome('neutral', 'Summe 7') })
    expect(wrapper.find('.outcome.tone-neutral').text()).toBe('Summe 7')
  })

  it('renders an error', () => {
    const wrapper = mountPanel({ phase: 'error', values: null, error: 'Zu viele Würfel.' })
    expect(wrapper.find('.error').text()).toBe('Zu viele Würfel.')
  })

  it('closes about 8 s after the values when no outcome comes', async () => {
    const wrapper = mountPanel()
    await vi.advanceTimersByTimeAsync(7999)
    expect(wrapper.emitted('close')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('closes about 6 s after the outcome, which resets the timer', async () => {
    const wrapper = mountPanel()
    await vi.advanceTimersByTimeAsync(5000)
    await wrapper.setProps({ outcome: outcome('good') })
    // The values timer would have fired at 8 s; the outcome moved it to 11 s.
    await vi.advanceTimersByTimeAsync(3000)
    expect(wrapper.emitted('close')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(2999)
    expect(wrapper.emitted('close')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('closes 8 s after an error', async () => {
    const wrapper = mountPanel({ phase: 'error', values: null, error: 'Kaputt.' })
    await vi.advanceTimersByTimeAsync(8000)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('resets the timer when the next roll arrives', async () => {
    const wrapper = mountPanel()
    await vi.advanceTimersByTimeAsync(4000)
    await wrapper.setProps({ rollId: 'r2', values: null })
    await vi.advanceTimersByTimeAsync(5000)
    expect(wrapper.emitted('close')).toBeUndefined()
    await wrapper.setProps({ values: [{ label: 'W6', value: 4 }] })
    await vi.advanceTimersByTimeAsync(8000)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('closes with the button', async () => {
    const wrapper = mountPanel()
    await wrapper.find('button.close').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('clears the timer on unmount', async () => {
    const wrapper = mountPanel()
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.emitted('close')).toBeUndefined()
  })
})
