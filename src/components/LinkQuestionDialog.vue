<script setup lang="ts">
defineProps<{ server: string; error?: string | null }>()

const emit = defineEmits<{ connect: []; decline: [] }>()
</script>

<template>
  <div class="overlay">
    <section class="dialog" role="alertdialog" aria-label="Session Helper möchte sich verbinden">
      <h3>Session Helper möchte sich verbinden</h3>
      <p class="address">{{ server }}</p>
      <p class="hint">Nur verbinden, wenn du diese Anfrage erwartet hast.</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="actions">
        <button class="primary" @click="emit('connect')">Verbinden</button>
        <button @click="emit('decline')">Ablehnen</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 300;
  display: grid;
  place-items: center;
  background: var(--panel);
  padding: 1rem;
}

.dialog {
  width: min(24rem, 100%);
  padding: 1rem 1.25rem;
  background: var(--popover);
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  text-align: center;
}

.dialog h3 {
  margin: 0 0 0.5rem;
  font-size: 1.1rem;
}

.address {
  word-break: break-all;
  color: var(--accent);
}

.hint {
  color: var(--muted);
  font-size: 0.9rem;
}

.error {
  color: var(--danger);
}

.actions {
  display: flex;
  justify-content: center;
  gap: 0.5rem;
  margin-top: 1rem;
}
</style>
