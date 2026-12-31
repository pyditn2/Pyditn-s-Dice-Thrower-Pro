<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'

import DiceStage from '@/components/DiceStage.vue'
import type { LinkOutcome } from '@/link/protocol'

const props = defineProps<{
  rollId: string
  title: string
  subtitle: string
  labels: string[]
  phase: 'waiting' | 'rolling' | 'done' | 'error'
  values: { label: string; value: number }[] | null
  outcome: LinkOutcome | null
  error: string | null
}>()

const emit = defineEmits<{ close: [] }>()

/** Closes itself: about 6 s after the outcome, about 8 s after the values (or error) if none comes. */
const CLOSE_AFTER_OUTCOME_MS = 6000
const CLOSE_AFTER_VALUES_MS = 8000
let timer: ReturnType<typeof setTimeout> | null = null

function clearTimer(): void {
  if (timer) clearTimeout(timer)
  timer = null
}

watch(
  () => [props.rollId, props.values, props.error, props.outcome],
  () => {
    clearTimer()
    if (props.outcome) {
      timer = setTimeout(() => emit('close'), CLOSE_AFTER_OUTCOME_MS)
    } else if (props.values || props.error) {
      timer = setTimeout(() => emit('close'), CLOSE_AFTER_VALUES_MS)
    }
  },
  { immediate: true },
)

onBeforeUnmount(clearTimer)

const toneClass = computed(() => (props.outcome ? `tone-${props.outcome.tone}` : ''))
const showStage = computed(() => props.phase === 'rolling' || props.phase === 'done')
</script>

<template>
  <section class="link-roll panel" role="status" aria-live="polite" :data-roll-id="rollId">
    <header class="head">
      <div class="titles">
        <h3>{{ title }}</h3>
        <p v-if="subtitle" class="subtitle">{{ subtitle }}</p>
      </div>
      <button class="close" aria-label="Schließen" @click="emit('close')">×</button>
    </header>

    <DiceStage v-if="showStage" :labels="labels" :view-layer="1" />
    <p v-else-if="phase === 'waiting'" class="hint">Gleich wird gewürfelt …</p>

    <ul v-if="values" class="values">
      <li v-for="(entry, index) in values" :key="index">
        <span class="label">{{ entry.label }}</span>
        <strong>{{ entry.value }}</strong>
      </li>
    </ul>
    <p v-if="outcome" class="outcome" :class="toneClass">{{ outcome.text }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.link-roll {
  position: fixed;
  top: 4.5rem;
  left: 50%;
  transform: translateX(-50%);
  z-index: 150;
  width: min(46rem, calc(100vw - 2rem));
  max-height: calc(100vh - 6rem);
  overflow-y: auto;
  padding: 0.75rem 1rem 1rem;
  background: var(--popover);
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  text-align: center;
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.5rem;
}

.titles {
  text-align: left;
}

.titles h3 {
  margin: 0;
  font-size: 1.1rem;
}

.subtitle {
  margin: 0.15rem 0 0;
  color: var(--muted);
  font-size: 0.9rem;
}

.close {
  background: none;
  border: none;
  font-size: 1.4rem;
  line-height: 1;
  padding: 0 0.25rem;
}

/* All dice of a check side by side, so nobody has to scroll for the third one or the result. */
.link-roll :deep(.views:not([data-count='1'])) {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.75rem;
}

.link-roll :deep(.views[data-count='2']) {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.hint {
  color: var(--muted);
}

.values {
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.5rem 1rem;
  padding: 0;
  margin: 0.75rem 0 0;
}

.values .label {
  color: var(--muted);
  margin-right: 0.35rem;
}

.outcome {
  margin: 0.75rem 0 0;
  font-size: 1.15rem;
  font-weight: bold;
}

.tone-good {
  color: var(--success);
}

.tone-bad {
  color: var(--danger);
}

.tone-neutral {
  color: var(--text);
}

.error {
  color: var(--danger);
}
</style>
