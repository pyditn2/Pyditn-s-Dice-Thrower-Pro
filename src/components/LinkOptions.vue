<script setup lang="ts">
import { computed, ref } from 'vue'

import { useLinkStore } from '@/stores/link'

const link = useLinkStore()
const pasted = ref('')

const connected = computed(
  () =>
    link.state.status === 'connected' ||
    link.state.status === 'interrupted' ||
    link.state.status === 'connecting',
)

const statusText = computed(() => {
  switch (link.state.status) {
    case 'connecting':
      return 'Verbinde …'
    case 'connected':
      return 'Verbunden'
    case 'interrupted':
      return 'Unterbrochen – neuer Versuch läuft'
    case 'ended':
      return 'Beendet'
    default:
      return 'Nicht verbunden'
  }
})

function connectPasted(): void {
  link.connectFromInput(pasted.value)
}
</script>

<template>
  <section class="link-options">
    <h3>Session Helper</h3>
    <template v-if="connected">
      <p class="row">
        <span>Server</span>
        <span class="address">{{ link.state.server }}</span>
      </p>
      <p class="row">
        <span>Held</span>
        <span>{{ link.heroName ?? '–' }}</span>
      </p>
      <p class="row">
        <span>Status</span>
        <span>{{ statusText }}</span>
      </p>
      <p v-if="link.state.message" class="hint">{{ link.state.message }}</p>
      <button class="danger" @click="link.disconnect()">Trennen</button>
    </template>
    <template v-else>
      <p class="row">
        <span>Status</span>
        <span>{{ statusText }}</span>
      </p>
      <p v-if="link.state.message" class="error" role="alert">{{ link.state.message }}</p>
      <label class="field">
        <span>Link</span>
        <input
          v-model="pasted"
          type="text"
          placeholder="https://…/#/verbinden?server=…&code=…"
          @keyup.enter="connectPasted"
        />
      </label>
      <button class="primary" :disabled="!pasted.trim()" @click="connectPasted">Verbinden</button>
      <p v-if="link.connectError" class="error" role="alert">{{ link.connectError }}</p>
    </template>
  </section>
</template>

<style scoped>
.link-options {
  text-align: left;
}

.row {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  margin: 0.25rem 0;
  font-size: 0.9rem;
}

.row span:first-child {
  color: var(--muted);
}

.address {
  word-break: break-all;
  text-align: right;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin: 0.5rem 0;
  font-size: 0.9rem;
}

.field span {
  color: var(--muted);
}

.field input {
  width: 100%;
}

.hint {
  color: var(--muted);
  font-size: 0.85rem;
}

.error {
  color: var(--danger);
  font-size: 0.85rem;
}

button {
  width: 100%;
  margin-top: 0.5rem;
}
</style>
