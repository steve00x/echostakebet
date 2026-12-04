<script setup lang="ts">
// Opened from a group's QR code or invite link (/chat/join/CODE): joins the group
// (or sends a join request when admins approve new members) and opens it.
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/AppIcon.vue';
import { ApiError, post } from '@/api/client';
import { t } from '@/i18n';

const route = useRoute();
const router = useRouter();
const state = ref<'joining' | 'pending' | 'error'>('joining');
const message = ref('');

onMounted(async () => {
  const code = String(route.params.code ?? '').trim();
  try {
    const { id, pending } = await post<{ id: number; pending: boolean }>('/chat/join', { code });
    if (pending) state.value = 'pending';
    else void router.replace(`/chat/${id}`);
  } catch (e) {
    state.value = 'error';
    message.value = e instanceof ApiError ? e.message : t('Could not join this group');
  }
});
</script>

<template>
  <div class="page join">
    <section class="card card-pad box">
      <template v-if="state === 'joining'">
        <div class="spin" aria-hidden="true" />
        <h1>{{ $t('Joining the group…') }}</h1>
      </template>
      <template v-else-if="state === 'pending'">
        <AppIcon name="clock" :size="34" />
        <h1>{{ $t('Request sent') }}</h1>
        <p class="muted">{{ $t('The group admins approve new members. You will be notified when they let you in.') }}</p>
        <RouterLink to="/chat" class="btn btn-primary">{{ $t('Back to chats') }}</RouterLink>
      </template>
      <template v-else>
        <AppIcon name="info" :size="34" />
        <h1>{{ $t('Could not join') }}</h1>
        <p class="muted">{{ message }}</p>
        <p class="small muted">{{ $t('If you have not used chat yet, open Chat first to choose a username and accept the chat rules.') }}</p>
        <RouterLink to="/chat" class="btn btn-primary">{{ $t('Open Chat') }}</RouterLink>
      </template>
    </section>
  </div>
</template>

<style scoped>
.join {
  display: grid;
  place-items: center;
  min-height: 60vh;
}
.box {
  max-width: 420px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  text-align: center;
}
.box h1 {
  margin: 0;
  font-size: var(--fs-xl);
}
.box p {
  margin: 0;
}
.box :deep(svg) {
  color: var(--coral);
}
.spin {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 3px solid rgba(214, 180, 106, 0.25);
  border-top-color: #d6b46a;
  animation: jspin 0.9s linear infinite;
}
@keyframes jspin {
  to {
    transform: rotate(360deg);
  }
}
</style>
