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

createApp(App).use(createPinia()).use(router).mount('#app');
registerServiceWorker();
