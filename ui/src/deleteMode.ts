import { ref } from 'vue';

/**
 * "Select what to delete" state shared by the Tasks and Configs pages: off until the user clicks Delete, then a set of picked
 * keys. Rows that cannot be deleted (an experiment used them) are never pickable; callers pass only deletable keys to `pickMany`.
 */
export function useDeleteMode() {
  const selecting = ref(false);
  const picked = ref<string[]>([]);
  const has = (k: string) => picked.value.includes(k);
  const toggle = (k: string) => { picked.value = has(k) ? picked.value.filter((x) => x !== k) : [...picked.value, k]; };
  /** Tick or untick a whole set (for example the current page). */
  const pickMany = (keys: string[], on: boolean) => {
    picked.value = on ? [...new Set([...picked.value, ...keys])] : picked.value.filter((x) => !keys.includes(x));
  };
  const start = () => { picked.value = []; selecting.value = true; };
  const stop = () => { picked.value = []; selecting.value = false; };
  return { selecting, picked, has, toggle, pickMany, start, stop };
}

/** One sentence for what a delete did, including what was kept because an experiment used it. */
export function deleteSummary(noun: string, r: { deleted: unknown[]; in_use: unknown[]; not_found: unknown[] }): string {
  const s = (n: number) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const parts = [`Deleted ${s(r.deleted.length)}`];
  if (r.in_use.length) parts.push(`kept ${r.in_use.length} that an experiment used`);
  if (r.not_found.length) parts.push(`${r.not_found.length} no longer existed`);
  return parts.join(', ') + '.';
}
