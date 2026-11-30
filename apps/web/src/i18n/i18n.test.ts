import { describe, expect, it } from 'vitest';
import { lang, t } from './index';
import { SW } from './sw';

describe('i18n', () => {
  it('translates to Kiswahili, fills placeholders and falls back to English', () => {
    lang.value = 'en';
    expect(t('Deposit')).toBe('Deposit');
    lang.value = 'sw';
    expect(t('Deposit')).toBe('Weka pesa');
    expect(t('Place free bet {amount}', { amount: 'KES 150' })).toBe('Weka bet ya bure KES 150');
    expect(t('A string nobody translated')).toBe('A string nobody translated');
    lang.value = 'en';
  });

  it('keeps every placeholder in each translation', () => {
    for (const [en, sw] of Object.entries(SW)) {
      const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(vars(sw), en).toEqual(vars(en));
    }
  });
});
