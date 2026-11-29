import { onBeforeUnmount, ref, shallowRef, watch, type WatchSource } from 'vue';

/**
 * Loads data with consistent loading / error state. Re-runs when `deps` change
 * and optionally polls (`refreshMs`) without flashing the loading state.
 */
export function useAsync<T>(fn: () => Promise<T>, opts: { deps?: WatchSource[]; refreshMs?: number } = {}) {
  const data = shallowRef<T | null>(null);
  const error = ref<string | null>(null);
  const loading = ref(true);
  let seq = 0;

  async function run(quiet = false) {
    const id = ++seq;
    if (!quiet) loading.value = true;
    try {
      const r = await fn();
      if (id === seq) {
        data.value = r;
        error.value = null;
      }
    } catch (e) {
      if (id === seq && !quiet) error.value = e instanceof Error ? e.message : 'Something went wrong';
    } finally {
      if (id === seq) loading.value = false;
    }
  }

  if (opts.deps?.length) watch(opts.deps, () => run());
  run();
  let timer: ReturnType<typeof setInterval> | undefined;
  if (opts.refreshMs) timer = setInterval(() => run(true), opts.refreshMs);
  onBeforeUnmount(() => clearInterval(timer));

  return { data, error, loading, reload: () => run() };
}
