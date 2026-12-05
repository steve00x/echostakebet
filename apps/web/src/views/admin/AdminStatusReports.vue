<script setup lang="ts">
// Status moderation: reported and auto-flagged statuses. Remove one (it disappears
// for everyone) or dismiss the report. Photos load only when you ask.
import { onMounted, ref } from 'vue';
import { ApiError, blobUrl, get, post } from '@/api/client';
import { useUi } from '@/stores/ui';

interface Row { id: number; statusId: number; reason: string; reportedAt: number; kind: string; body: string | null; author: { id: number; username: string | null }; postedAt: number; removed: boolean }
const ui = useUi();
const rows = ref<Row[] | null>(null);
const show = ref<'open' | 'closed'>('open');
const photos = ref<Record<number, string | null>>({});
const when = (ts: number) => new Date(ts).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi' });

async function load() {
  rows.value = (await get<{ reports: Row[] }>(`/admin/chat/statuses?status=${show.value}`)).reports;
}
async function viewPhoto(r: Row) {
  photos.value = { ...photos.value, [r.statusId]: await blobUrl(`/admin/chat/statuses/${r.statusId}/image`) };
}
async function act(path: string, msg: string) {
  try {
    await post(path);
    ui.toast(msg, 'success');
    await load();
  } catch (e) {
    ui.toast(e instanceof ApiError ? e.message : 'Could not do that', 'error');
  }
}
onMounted(load);
</script>

<template>
  <section class="card card-pad sr">
    <div class="head">
      <h3>Status reports</h3>
      <div class="seg">
        <button class="seg-btn" :class="{ active: show === 'open' }" @click="show = 'open'; load()">Open</button>
        <button class="seg-btn" :class="{ active: show === 'closed' }" @click="show = 'closed'; load()">Closed</button>
      </div>
    </div>
    <p v-if="rows && !rows.length" class="muted small">Nothing to review.</p>
    <article v-for="r in rows ?? []" :key="r.id" class="row">
      <div class="meta small muted">
        <strong>{{ r.author.username ?? `#${r.author.id}` }}</strong> · posted {{ when(r.postedAt) }} · reported {{ when(r.reportedAt) }}
        <span v-if="r.removed" class="tag">removed</span>
      </div>
      <p class="reason"><span class="tag" :class="r.reason.startsWith('Auto') ? 'red' : ''">{{ r.reason }}</span></p>
      <p v-if="r.body" class="body">{{ r.body }}</p>
      <template v-if="r.kind === 'image'">
        <img v-if="photos[r.statusId]" :src="photos[r.statusId]!" class="ph" alt="Reported status photo" />
        <button v-else class="btn btn-ghost btn-sm" @click="viewPhoto(r)">View photo</button>
      </template>
      <div v-if="show === 'open'" class="acts">
        <button v-if="!r.removed" class="btn btn-sm danger" @click="act(`/admin/chat/statuses/${r.statusId}/remove`, 'Status removed')">Remove status</button>
        <button class="btn btn-ghost btn-sm" @click="act(`/admin/chat/status-reports/${r.id}/dismiss`, 'Report dismissed')">Dismiss</button>
      </div>
    </article>
  </section>
</template>

<style scoped>
.sr {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}
.head h3 {
  margin: 0;
}
.row {
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
.reason,
.body {
  margin: 6px 0;
}
.body {
  white-space: pre-wrap;
}
.ph {
  max-width: 260px;
  max-height: 260px;
  border-radius: 10px;
  display: block;
}
.acts {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}
.danger {
  background: var(--danger);
  color: #fff;
}
</style>
