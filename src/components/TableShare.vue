<script setup lang="ts">
import { computed } from 'vue'

import { useLinkStore } from '@/stores/link'
import { useSettingsStore } from '@/stores/settings'

/** The switch "Am Spieltisch zeigen" and what became of the last roll there. */
const props = defineProps<{
  what: 'checks' | 'freeRolls'
  /** The character the checks are made with. */
  characterId?: string | null
}>()

const link = useLinkStore()
const { settings } = useSettingsStore()

/** Checks of other characters mean nothing at the table. */
const foreign = computed(() => props.what === 'checks' && props.characterId !== link.heroId)
</script>

<template>
  <div v-if="link.takesThrows" class="table-share">
    <p v-if="link.table === null" class="hint" role="status">
      Privat · Wähle im Session Helper eine passende Session, um Würfe zu teilen.
    </p>
    <p v-else-if="foreign" class="hint">
      Am Spieltisch erscheinen nur Proben von {{ link.heroName ?? 'deinem verbundenen Helden' }}.
    </p>
    <template v-else>
      <p class="destination">
        <strong>{{ settings.share[what] ? 'Am Tisch' : 'Privat' }}</strong>
        · {{ link.heroName ?? 'Spielleitung' }} · {{ link.table?.name ?? 'Session Helper' }}
        <span v-if="link.table?.status === 'planned'">(geplant)</span>
        <span v-if="link.table?.status === 'paused'">(pausiert)</span>
      </p>
      <label class="check">
        <input v-model="settings.share[what]" type="checkbox" />
        Am Spieltisch zeigen
      </label>
      <p v-if="link.tableNote" class="note" :class="link.tableNote.tone" role="status">
        {{
          link.tableNote.shown ? `Am Spieltisch zählt: ${link.tableNote.text}` : link.tableNote.text
        }}
      </p>
    </template>
  </div>
</template>

<style scoped>
.table-share {
  text-align: center;
  font-size: 0.9rem;
}

.destination {
  margin: 0 0 0.25rem;
  overflow-wrap: anywhere;
}
.check {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  cursor: pointer;
}

.hint,
.note {
  margin: 0.35rem 0 0;
  color: var(--muted);
}

.note.good {
  color: var(--success);
}

.note.bad {
  color: var(--danger);
}
</style>
