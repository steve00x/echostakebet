<script setup lang="ts">
import { onMounted, ref } from 'vue';
import AppIcon from '@/components/AppIcon.vue';
import { get, post } from '@/api/client';
import { dateTime, timeAgo } from '@/utils/format';
import { useUi } from '@/stores/ui';

interface Status {
  dir: string;
  copyDir: string | null;
  keep: number;
  last: { at: number; name: string; copied: boolean } | null;
  files: { name: string; size: number; createdAt: number; copied: boolean }[];
}
const ui = useUi();
const s = ref<Status | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);

async function load() {
  try {
    s.value = await get<Status>('/admin/backups');
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load';
  }
}
async function backup() {
  busy.value = true;
  error.value = null;
  try {
    const r = await post<{ backup: { name: string; copied: boolean } }>('/admin/backups');
    ui.toast(`Backup saved: ${r.backup.name}`, 'success');
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Backup failed';
  } finally {
    busy.value = false;
  }
}
onMounted(load);
const size = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const stale = () => !s.value?.last || Date.now() - s.value.last.at > 36 * 3600_000;
</script>

<template>
  <div class="bk">
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <section class="card card-pad head">
      <div class="state">
        <span class="ic" :class="{ bad: s && stale() }"><AppIcon name="database" :size="22" /></span>
        <div>
          <h2>Database backups</h2>
          <p v-if="s?.last" class="muted small">Last backup {{ timeAgo(s.last.at) }} ({{ dateTime(s.last.at) }}){{ s.last.copied ? ' · copied to the second folder' : '' }}</p>
          <p v-else-if="s" class="muted small">No backup yet. The first one runs a minute after the server starts, then every day.</p>
        </div>
      </div>
      <button class="btn btn-primary" :aria-busy="busy" :disabled="busy" @click="backup"><AppIcon name="download" :size="16" /> Back up now</button>
    </section>

    <div v-if="s && !s.copyDir" class="alert alert-warn">
      <strong>Backups are only on this computer.</strong> If the laptop is lost or its disk fails, they go too.
      Set <code>BACKUP_COPY_DIR</code> in <code>apps/api/.env</code> to a OneDrive or Google Drive folder so each backup is also copied to the cloud.
    </div>

    <section v-if="s" class="card">
      <div class="meta muted small">
        <span>Folder: <code>{{ s.dir }}</code></span>
        <span v-if="s.copyDir">Second copy: <code>{{ s.copyDir }}</code></span>
        <span>Keeps the newest {{ s.keep }}</span>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>File</th><th>Created</th><th class="r">Size</th><th>Second copy</th></tr></thead>
          <tbody>
            <tr v-for="f in s.files" :key="f.name">
              <td class="num">{{ f.name }}</td>
              <td class="muted">{{ dateTime(f.createdAt) }}</td>
              <td class="r num">{{ size(f.size) }}</td>
              <td>{{ s.copyDir ? (f.copied ? 'Yes' : 'Missing') : '—' }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="!s.files.length" class="empty">No backup files yet.</div>
      </div>
    </section>

    <section class="card card-pad">
      <h2>Restoring a backup</h2>
      <ol class="small steps">
        <li>Stop EchoStake (Ctrl+C in its window).</li>
        <li>Copy your current database file somewhere safe, just in case.</li>
        <li>Copy the backup file over the database file named in <code>DB_FILE</code> (for example <code>apps/api/data/echostake-live.db</code>), and delete the <code>-wal</code> and <code>-shm</code> files next to it.</li>
        <li>Start EchoStake again with <code>npm start</code>.</li>
      </ol>
    </section>
  </div>
</template>

<style scoped>
.bk {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.state {
  display: flex;
  gap: 12px;
  align-items: center;
}
.state h2 {
  margin: 0 0 2px;
}
.state p {
  margin: 0;
}
.ic {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--success) 16%, transparent);
  color: var(--success);
}
.ic.bad {
  background: color-mix(in srgb, var(--warn) 16%, transparent);
  color: var(--warn);
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}
code {
  word-break: break-all;
}
.steps {
  margin: 8px 0 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
</style>
