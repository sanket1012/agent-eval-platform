import { computed, ref, type Ref } from 'vue';

export type Dir = 'asc' | 'desc';
export type SortValue = string | number | boolean | null | undefined;
export interface SortState { key: Ref<string>; dir: Ref<Dir>; toggle: (k: string) => void }

/**
 * Click-a-column-header sorting shared by every data table.
 * `by` maps a column key to the value to sort on (a record, or a function for columns that are generated from data). Numbers start high-to-low, text starts A-Z; clicking the same
 * header again reverses, a third click returns to the table's natural order. Empty values always sort last.
 */
type Accessor<T> = (r: T) => SortValue;
export function useSort<T>(rows: () => T[], by: Record<string, Accessor<T>> | ((key: string) => Accessor<T> | undefined), initial?: { key: string; dir?: Dir }) {
  const accessor = (k: string) => (typeof by === 'function' ? by(k) : by[k]);
  const key = ref(initial?.key ?? '');
  const dir = ref<Dir>(initial?.dir ?? 'asc');
  let start: Dir = dir.value;

  const sorted = computed(() => {
    const list = rows();
    const f = accessor(key.value);
    if (!f) return list;
    const m = dir.value === 'asc' ? 1 : -1;
    return list.map((r, i) => ({ r, v: f(r), i })).sort((a, b) => {
      const an = a.v == null || a.v === '';
      const bn = b.v == null || b.v === '';
      if (an || bn) return an === bn ? a.i - b.i : an ? 1 : -1;
      const c = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : String(a.v).localeCompare(String(b.v), undefined, { numeric: true });
      return c * m || a.i - b.i;
    }).map((x) => x.r);
  });

  const toggle = (k: string) => {
    if (key.value !== k) {
      key.value = k;
      const first = rows().map((r) => accessor(k)?.(r)).find((v) => v != null && v !== '');
      start = typeof first === 'number' || typeof first === 'boolean' ? 'desc' : 'asc';
      dir.value = start;
    } else if (dir.value === start) dir.value = start === 'asc' ? 'desc' : 'asc';
    else { key.value = initial?.key ?? ''; dir.value = initial?.dir ?? 'asc'; start = dir.value; }
  };
  return { sorted, state: { key, dir, toggle } as SortState };
}
