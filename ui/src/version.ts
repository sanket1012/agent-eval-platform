import { onBeforeUnmount, onMounted, ref } from 'vue';

/** The hashed entry script a page was built with, for example "/assets/index-AbC123.js"; null when there is none (dev server). */
export const entryOf = (html: string): string | null => html.match(/\/assets\/index-[\w-]+\.js/)?.[0] ?? null;

/**
 * A single-page app keeps running the code it first loaded, so a tab left open across a deploy shows the old behaviour until it is
 * reloaded. This asks the server for the current page now and then (and when the tab gets focus) and reports when its entry script
 * is no longer the one this tab loaded.
 */
export function useNewVersion(everyMs = 60_000) {
  const stale = ref(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  const loaded = typeof document === 'undefined' ? null : entryOf(document.documentElement.outerHTML);
  async function check() {
    if (!loaded) return;
    try {
      const r = await fetch('/', { cache: 'no-store' });
      const now = entryOf(await r.text());
      if (now && now !== loaded) stale.value = true;
    } catch { /* offline or restarting: try again next time */ }
  }
  onMounted(() => { void check(); timer = setInterval(check, everyMs); window.addEventListener('focus', check); });
  onBeforeUnmount(() => { clearInterval(timer); window.removeEventListener('focus', check); });
  return { stale, reload: () => window.location.reload() };
}
