<script setup lang="ts">
// Bet Bot bookmaker catalogue: what users can choose from, licence status, links and odds sources.
import { onMounted, ref } from 'vue';
import { ApiError, get, put } from '@/api/client';
import { useUi } from '@/stores/ui';

interface Source { type: 'oddspapi' | 'agent' | 'feed'; slug?: string; url?: string }
interface Book { id: string; name: string; tier: number; role: 'betting' | 'reference'; url: string; licenseStatus: string; sources: Source[]; available: boolean }

const ui = useUi();
const books = ref<Book[] | null>(null);
const sourcesText = ref<Record<string, string>>({});
const describe = (s: Source) => (s.type === 'oddspapi' ? `oddspapi:${s.slug}` : s.type === 'feed' ? `feed:${s.url}` : 'agent');
const parseSources = (text: string): Source[] => text.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
  if (x === 'agent') return { type: 'agent' };
  if (x.startsWith('oddspapi:')) return { type: 'oddspapi', slug: x.slice(9) };
  if (x.startsWith('feed:')) return { type: 'feed', url: x.slice(5) };
  throw new Error(`Unknown source "${x}". Use agent, oddspapi:<slug> or feed:<https url>.`);
});

async function load() {
  books.value = (await get<{ books: Book[] }>('/admin/bot/books')).books;
  sourcesText.value = Object.fromEntries(books.value.map((b) => [b.id, b.sources.map(describe).join(', ')]));
}

async function save(b: Book, patch: Partial<Book>) {
  try {
    const r = await put<{ book: Book }>(`/admin/bot/books/${b.id}`, patch);
    Object.assign(b, r.book);
    ui.toast(`${b.name} saved`, 'success');
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : (e as Error).message, 'error');
    await load();
  }
}
function saveSources(b: Book) {
  try {
    void save(b, { sources: parseSources(sourcesText.value[b.id] ?? '') });
  } catch (e) {
    ui.toast((e as Error).message, 'error');
  }
}

onMounted(load);
</script>

<template>
  <section class="card card-pad">
    <p class="muted small">
      Users choose from these bookmakers on their Bet Bot page. Licence status starts as "unknown": check the current BCLB list and set it.
      Reference bookmakers (Pinnacle, bet365) are read-only benchmarks and can never be bet on.
      Odds sources are tried in order: <code>oddspapi:&lt;slug&gt;</code> (needs ODDSPAPI_API_KEY), <code>agent</code> (the user's own agent), <code>feed:&lt;https url&gt;</code>.
    </p>
    <div class="table-wrap">
      <table class="table">
        <thead><tr><th>Bookmaker</th><th>Role</th><th>Website</th><th>Licence</th><th>Odds sources</th><th>Offered</th></tr></thead>
        <tbody>
          <tr v-for="b in books ?? []" :key="b.id">
            <td><strong>{{ b.name }}</strong><div class="muted small">{{ b.id }} · tier {{ b.tier }}</div></td>
            <td>{{ b.role === 'reference' ? '📊 reference' : 'betting' }}</td>
            <td><input class="input" :value="b.url" placeholder="https://" @change="save(b, { url: ($event.target as HTMLInputElement).value.trim() })" /></td>
            <td>
              <select class="input" :value="b.licenseStatus" @change="save(b, { licenseStatus: ($event.target as HTMLSelectElement).value })">
                <option value="listed">On the licence list</option>
                <option value="not_listed">Not on the latest list</option>
                <option value="unknown">Unknown</option>
              </select>
            </td>
            <td><input v-model="sourcesText[b.id]" class="input" @change="saveSources(b)" /></td>
            <td><label class="switch"><input type="checkbox" :checked="b.available" @change="save(b, { available: !b.available })" /><span /></label></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.input { min-width: 140px; }
td { vertical-align: middle; }
</style>
