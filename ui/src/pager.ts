import { computed, ref, watch, type Ref } from 'vue';

/** Client-side paging. Default 20 per page; the page resets to 1 whenever the list changes (a new filter, say). */
export function usePager<T>(items: Ref<T[]>, initialSize = 20) {
  const page = ref(1);
  const size = ref(initialSize);
  const pages = computed(() => Math.max(1, Math.ceil(items.value.length / size.value)));
  watch([() => items.value.length, size], () => { page.value = 1; });
  const slice = computed(() => items.value.slice((page.value - 1) * size.value, page.value * size.value));
  return { page, size, pages, slice, total: computed(() => items.value.length) };
}
