import { createApp } from 'vue';
import { createPinia } from 'pinia';
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/space-grotesk/700.css';
import './styles/main.css';
import App from './App.vue';
import { router } from './router';
import { registerServiceWorker } from './composables/usePwaInstall';
import { t } from './i18n';

const app = createApp(App).use(createPinia()).use(router);
app.config.globalProperties.$t = t;
app.mount('#app');

// Installed app: keep the opening screen up briefly so it doesn't flash, then fade it out.
const splash = document.getElementById('splash');
if (splash) {
  const wait = Math.max(0, 900 - performance.now());
  setTimeout(() => {
    splash.classList.add('gone');
    setTimeout(() => splash.remove(), 400);
  }, wait);
}
registerServiceWorker();
