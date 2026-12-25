import { computed, ref, type Ref } from 'vue';
import type { TaskRow } from './types';

/**
 * Search text, category and grader-type filters over a task list, shared by the Tasks page and the experiment task picker.
 * A task matches a grader type if it has at least one grader of that type. Each dropdown option's count is how many tasks
 * picking it would show given the other filters, so an option never leads to an empty list by surprise.
 */
export function useTaskFilter(tasks: Ref<TaskRow[]>, initialSearch = '') {
  const search = ref(initialSearch);
  const category = ref('');
  const grader = ref('');

  const matches = (t: TaskRow, skip?: 'category' | 'grader') => {
    const q = search.value.trim().toLowerCase();
    return (skip === 'category' || !category.value || t.category === category.value)
      && (skip === 'grader' || !grader.value || t.graders.includes(grader.value))
      && (!q || t.id.toLowerCase().includes(q) || t.description.toLowerCase().includes(q));
  };
  const shown = computed(() => tasks.value.filter((t) => matches(t)));
  const tally = (values: (t: TaskRow) => Iterable<string>, skip: 'category' | 'grader') => {
    const m = new Map<string, number>();
    tasks.value.forEach((t) => { for (const v of new Set(values(t))) m.set(v, (m.get(v) ?? 0) + (matches(t, skip) ? 1 : 0)); });
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  };
  const cats = computed(() => tally((t) => [t.category], 'category'));
  const graderTypes = computed(() => tally((t) => t.graders, 'grader'));
  const countAll = (skip: 'category' | 'grader') => tasks.value.filter((t) => matches(t, skip)).length;
  return { search, category, grader, shown, cats, graderTypes, countAll };
}
