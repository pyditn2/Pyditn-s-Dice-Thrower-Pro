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
    <p v-if="foreign" class="hint">
      Am Spieltisch erscheinen nur Proben von {{ link.heroName ?? 'deinem verbundenen Helden' }}.
    </p>
    <template v-else>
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
