import { shallowRef } from 'vue';

/**
 * The app's own confirm / prompt boxes. The browser's built-in ones show the web
 * address ("c85zqt14-4000... says") and can't be styled, so EchoStake uses these.
 */
export interface DialogRequest {
  kind: 'confirm' | 'prompt';
  message: string;
  value: string;
  resolve: (v: boolean | string | null) => void;
}

export const dialog = shallowRef<DialogRequest | null>(null);

function open(kind: DialogRequest['kind'], message: string, value = '') {
  // A new box replaces one still open (that one counts as cancelled).
  dialog.value?.resolve(kind === 'confirm' ? false : null);
  return new Promise<boolean | string | null>((resolve) => {
    dialog.value = {
      kind,
      message,
      value,
      resolve: (v) => {
        dialog.value = null;
        resolve(v);
      },
    };
  });
}

/** Like confirm(): true for OK, false for Cancel. */
export const askConfirm = (message: string) => open('confirm', message) as Promise<boolean>;

/** Like prompt(): the typed text, or null for Cancel. */
export const askPrompt = (message: string, value = '') => open('prompt', message, value) as Promise<string | null>;
