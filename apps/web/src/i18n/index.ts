// Tiny i18n: English is the source text and the key; Kiswahili comes from a
// dictionary. A missing translation falls back to English, so the site never
// shows a blank. Use `$t('Text')` in templates and `t('Text')` in scripts;
// `{name}` placeholders are filled from `vars`.
import { ref, watch } from 'vue';
import { load, save } from '@/utils/storage';
import { SW } from './sw';

export type Lang = 'en' | 'sw';
export const LANGS: { code: Lang; label: string; short: string }[] = [
  { code: 'en', label: 'English', short: 'EN' },
  { code: 'sw', label: 'Kiswahili', short: 'SW' },
];

// Stored as { lang } so storage.load's JSON parsing reads it back reliably.
export const lang = ref<Lang>(load<{ lang?: Lang }>('es.lang', {}).lang === 'sw' ? 'sw' : 'en');

function applyLang(v: Lang) {
  save('es.lang', { lang: v });
  if (typeof document !== 'undefined') document.documentElement.lang = v === 'sw' ? 'sw' : 'en';
}
applyLang(lang.value);
watch(lang, applyLang);

export function t(text: string, vars?: Record<string, string | number>): string {
  let s = lang.value === 'sw' ? (SW[text] ?? text) : text;
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
  return s;
}

export const setLang = (v: Lang) => (lang.value = v);
