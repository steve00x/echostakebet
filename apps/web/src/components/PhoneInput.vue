<script setup lang="ts">
// Phone number with a country picker. Kenya is the default; players elsewhere
// pick their country and type their number the way they usually do. The model
// is the full international number (+447700900123), ready to send.
import { computed, ref, watch } from 'vue';
import { COUNTRY_LIST, flagOf, phoneForCountry } from '@shared/phone';
import { load, save } from '@/utils/storage';

const model = defineModel<string>({ required: true });
const props = withDefaults(defineProps<{ id?: string; invalid?: boolean; required?: boolean }>(), { id: 'phone', invalid: false, required: false });
const emit = defineEmits<{ valid: [boolean] }>();

const country = ref<string>(load<string>('es.country', 'KE'));
if (!COUNTRY_LIST.some((c) => c.code === country.value)) country.value = 'KE';
const typed = ref('');
const current = computed(() => COUNTRY_LIST.find((c) => c.code === country.value) ?? COUNTRY_LIST[0]!);
const full = computed(() => phoneForCountry(country.value, typed.value));

watch(
  [country, typed],
  () => {
    // A valid number goes out complete; otherwise what was typed, so the server can explain.
    model.value = full.value ? `+${full.value}` : typed.value.trim();
    emit('valid', !!full.value);
    save('es.country', country.value);
  },
  { immediate: true },
);
const placeholder = computed(() => (country.value === 'KE' ? '0712 345 678' : 'Your mobile number'));
</script>

<template>
  <div class="pin" :class="{ bad: invalid }">
    <label class="cc" :title="current.name">
      <span class="ccv" aria-hidden="true">{{ flagOf(current.code) }} <span class="num">+{{ current.dial }}</span> <span class="car">▾</span></span>
      <select v-model="country" :aria-label="$t('Country')">
        <option v-for="c in COUNTRY_LIST" :key="c.code" :value="c.code">{{ flagOf(c.code) }} {{ $t(c.name) }} (+{{ c.dial }})</option>
      </select>
    </label>
    <input
      :id="props.id"
      v-model="typed"
      class="input num"
      type="tel"
      inputmode="tel"
      autocomplete="tel-national"
      :placeholder="$t(placeholder)"
      :aria-invalid="invalid"
      :required="required"
    />
  </div>
</template>

<style scoped>
.pin {
  display: flex;
  gap: 6px;
}
.cc {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  min-height: 44px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--r);
  background: var(--surface-2);
  cursor: pointer;
}
.cc:focus-within {
  border-color: var(--coral);
  box-shadow: 0 0 0 3px var(--coral-soft);
}
.ccv {
  font-size: 15px;
  white-space: nowrap;
}
.car {
  font-size: 10px;
  color: var(--muted);
}
/* The real (native) picker sits on top, invisible: phones show their own list. */
.cc select {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
  font-size: 16px;
}
.pin .input {
  flex: 1;
  min-width: 0;
}
.pin.bad .input {
  border-color: var(--danger);
}
</style>
