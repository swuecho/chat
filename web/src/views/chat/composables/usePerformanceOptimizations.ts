import { ref, watch } from 'vue'
import type { Ref } from 'vue'

/**
 * Debounce utility for search input
 */
export function useDebounce<T>(value: Ref<T> | T, delay: number) {
  // Handle both refs and raw values
  const isRef = value && typeof value === 'object' && '__v_isRef' in value
  const initialValue = isRef ? (value as Ref<T>).value : value as T
  const debouncedValue = ref<T>(initialValue)

  let timeoutId: NodeJS.Timeout

  if (isRef) {
    // If it's a ref, watch the ref directly
    watch(value as Ref<T>, (newValue) => {
      clearTimeout(timeoutId)
      timeoutId = setTimeout(() => {
        debouncedValue.value = newValue
      }, delay)
    }, { immediate: true })
  }
  else {
    // If it's a raw value, watch it as a getter
    watch(() => value, (newValue) => {
      clearTimeout(timeoutId)
      timeoutId = setTimeout(() => {
        debouncedValue.value = newValue as T
      }, delay)
    }, { immediate: true })
  }

  return debouncedValue
}
