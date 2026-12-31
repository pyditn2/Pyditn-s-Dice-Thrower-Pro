import { watch, type Ref } from 'vue'

/** Marks the window title while something needs attention (a pairing question or a link roll). */
export function useTitleMark(active: Ref<boolean>): void {
  const base = document.title
  watch(
    active,
    (value) => {
      document.title = value ? `• ${base}` : base
    },
    { immediate: true },
  )
}
