/** Normalises Kenyan mobile numbers to 2547XXXXXXXX / 2541XXXXXXXX, or null if invalid. */
export function normalizeKenyanPhone(input: string): string | null {
  const digits = String(input).replace(/[\s()-]/g, '').replace(/^\+/, '');
  if (/^0[17]\d{8}$/.test(digits)) return '254' + digits.slice(1);
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^[17]\d{8}$/.test(digits)) return '254' + digits;
  return null;
}

export function localPhone(msisdn: string): string {
  return msisdn.startsWith('254') ? '0' + msisdn.slice(3) : msisdn;
}

export function maskPhone(msisdn: string): string {
  const l = localPhone(msisdn);
  return l.slice(0, 3) + '****' + l.slice(-3);
}
