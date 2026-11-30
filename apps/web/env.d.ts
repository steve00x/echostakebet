/// <reference types="vite/client" />
declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<object, object, unknown>;
  export default component;
}

// Global translate helper ($t) registered in main.ts.
declare module 'vue' {
  interface ComponentCustomProperties {
    $t: (text: string, vars?: Record<string, string | number>) => string;
  }
}
export {};
