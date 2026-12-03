/** Normalises Kenyan mobile numbers to 2547XXXXXXXX / 2541XXXXXXXX, or null if invalid. */
export function normalizeKenyanPhone(input: string): string | null {
  const digits = String(input).replace(/[\s()-]/g, '').replace(/^\+/, '');
  if (/^0[17]\d{8}$/.test(digits)) return '254' + digits.slice(1);
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^[17]\d{8}$/.test(digits)) return '254' + digits;
  return null;
}

/** Kenyan numbers are stored as 2547XXXXXXXX; any other country as its full international digits (no +). */
export const isKenyanPhone = (msisdn: string) => /^254[17]\d{8}$/.test(msisdn);

/**
 * Any mobile number: Kenyan in any local format, or another country's number
 * written with its country code (+44 7700 900123 or 0044...). Null if it can't be read.
 */
export function normalizePhone(input: string): string | null {
  const ke = normalizeKenyanPhone(input);
  if (ke) return ke;
  const raw = String(input).trim().replace(/[\s().-]/g, '');
  const intl = raw.startsWith('+') ? raw.slice(1) : raw.startsWith('00') ? raw.slice(2) : null;
  if (!intl || !/^[1-9]\d{7,14}$/.test(intl)) return null;
  if (intl.startsWith('254')) return null; // a Kenyan number in the wrong shape
  return intl;
}

// Calling codes for the countries players are most likely to come from (longest match wins).
const COUNTRIES: [string, string, string][] = [
  // East Africa
  ['254', 'KE', 'Kenya'], ['255', 'TZ', 'Tanzania'], ['256', 'UG', 'Uganda'], ['250', 'RW', 'Rwanda'], ['257', 'BI', 'Burundi'],
  ['251', 'ET', 'Ethiopia'], ['252', 'SO', 'Somalia'], ['211', 'SS', 'South Sudan'], ['253', 'DJ', 'Djibouti'], ['291', 'ER', 'Eritrea'],
  ['249', 'SD', 'Sudan'], ['261', 'MG', 'Madagascar'], ['230', 'MU', 'Mauritius'], ['248', 'SC', 'Seychelles'], ['269', 'KM', 'Comoros'],
  // Southern and Central Africa
  ['243', 'CD', 'DR Congo'], ['242', 'CG', 'Congo'], ['260', 'ZM', 'Zambia'], ['263', 'ZW', 'Zimbabwe'], ['265', 'MW', 'Malawi'],
  ['258', 'MZ', 'Mozambique'], ['27', 'ZA', 'South Africa'], ['267', 'BW', 'Botswana'], ['264', 'NA', 'Namibia'], ['266', 'LS', 'Lesotho'],
  ['268', 'SZ', 'Eswatini'], ['244', 'AO', 'Angola'], ['241', 'GA', 'Gabon'], ['237', 'CM', 'Cameroon'], ['235', 'TD', 'Chad'],
  ['236', 'CF', 'Central African Republic'],
  // West Africa
  ['234', 'NG', 'Nigeria'], ['233', 'GH', 'Ghana'], ['225', 'CI', "Côte d'Ivoire"], ['221', 'SN', 'Senegal'], ['223', 'ML', 'Mali'],
  ['226', 'BF', 'Burkina Faso'], ['227', 'NE', 'Niger'], ['229', 'BJ', 'Benin'], ['228', 'TG', 'Togo'], ['231', 'LR', 'Liberia'],
  ['232', 'SL', 'Sierra Leone'], ['224', 'GN', 'Guinea'], ['220', 'GM', 'Gambia'],
  // North Africa and the Middle East
  ['20', 'EG', 'Egypt'], ['212', 'MA', 'Morocco'], ['213', 'DZ', 'Algeria'], ['216', 'TN', 'Tunisia'], ['218', 'LY', 'Libya'],
  ['971', 'AE', 'United Arab Emirates'], ['966', 'SA', 'Saudi Arabia'], ['974', 'QA', 'Qatar'], ['968', 'OM', 'Oman'], ['965', 'KW', 'Kuwait'],
  ['973', 'BH', 'Bahrain'], ['962', 'JO', 'Jordan'], ['961', 'LB', 'Lebanon'], ['972', 'IL', 'Israel'], ['90', 'TR', 'Turkey'],
  // Asia and Oceania
  ['91', 'IN', 'India'], ['92', 'PK', 'Pakistan'], ['880', 'BD', 'Bangladesh'], ['94', 'LK', 'Sri Lanka'], ['977', 'NP', 'Nepal'],
  ['86', 'CN', 'China'], ['81', 'JP', 'Japan'], ['82', 'KR', 'South Korea'], ['62', 'ID', 'Indonesia'], ['60', 'MY', 'Malaysia'],
  ['63', 'PH', 'Philippines'], ['65', 'SG', 'Singapore'], ['66', 'TH', 'Thailand'], ['84', 'VN', 'Vietnam'], ['61', 'AU', 'Australia'],
  ['64', 'NZ', 'New Zealand'],
  // Europe
  ['44', 'GB', 'United Kingdom'], ['353', 'IE', 'Ireland'], ['49', 'DE', 'Germany'], ['33', 'FR', 'France'], ['39', 'IT', 'Italy'],
  ['34', 'ES', 'Spain'], ['351', 'PT', 'Portugal'], ['31', 'NL', 'Netherlands'], ['32', 'BE', 'Belgium'], ['41', 'CH', 'Switzerland'],
  ['43', 'AT', 'Austria'], ['46', 'SE', 'Sweden'], ['47', 'NO', 'Norway'], ['45', 'DK', 'Denmark'], ['358', 'FI', 'Finland'],
  ['48', 'PL', 'Poland'], ['420', 'CZ', 'Czechia'], ['36', 'HU', 'Hungary'], ['40', 'RO', 'Romania'], ['30', 'GR', 'Greece'],
  ['380', 'UA', 'Ukraine'], ['7', 'RU', 'Russia'],
  // The Americas
  ['1', 'US', 'USA / Canada'], ['52', 'MX', 'Mexico'], ['55', 'BR', 'Brazil'], ['54', 'AR', 'Argentina'], ['57', 'CO', 'Colombia'],
  ['56', 'CL', 'Chile'], ['51', 'PE', 'Peru'],
];

/** For a country picker: Kenya first, then A to Z. */
export const COUNTRY_LIST = [...COUNTRIES]
  .map(([dial, code, name]) => ({ dial, code, name }))
  .sort((a, b) => (a.code === 'KE' ? -1 : b.code === 'KE' ? 1 : a.name.localeCompare(b.name)));

/** A country's flag emoji from its two-letter code. */
export const flagOf = (code: string) =>
  /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : '🌍';

/**
 * A number typed the local way, for the country picked ("07700 900123" + United
 * Kingdom -> 447700900123). A number starting with + or 00 keeps its own code.
 */
export function phoneForCountry(countryCode: string, typed: string): string | null {
  const t = String(typed).trim();
  if (/^(\+|00)/.test(t) || countryCode === 'KE') return normalizePhone(t);
  const c = COUNTRY_LIST.find((x) => x.code === countryCode);
  if (!c) return normalizePhone(t);
  // Drop the local trunk "0" (most countries) before adding the country code.
  const local = t.replace(/[\s().-]/g, '').replace(/^0+/, '');
  if (!/^\d{4,14}$/.test(local)) return null;
  return normalizePhone('+' + c.dial + local);
}
/** The country a stored number belongs to, from its calling code. */
export function countryOfPhone(msisdn: string): { code: string; name: string } {
  let best: [string, string, string] | null = null;
  for (const c of COUNTRIES) if (msisdn.startsWith(c[0]) && (!best || c[0].length > best[0].length)) best = c;
  return best ? { code: best[1], name: best[2] } : { code: 'ZZ', name: 'Other country' };
}

/** Countries where EchoStake is licensed for betting and payments. Everywhere else: free features only. */
export const MONEY_COUNTRIES = ['KE'];
export const moneyAllowed = (msisdn: string) => MONEY_COUNTRIES.includes(countryOfPhone(msisdn).code) && (countryOfPhone(msisdn).code !== 'KE' || isKenyanPhone(msisdn));

export function localPhone(msisdn: string): string {
  if (msisdn.startsWith('254')) return '0' + msisdn.slice(3);
  return /^\d{8,15}$/.test(msisdn) ? '+' + msisdn : msisdn;
}

export function maskPhone(msisdn: string): string {
  const l = localPhone(msisdn);
  return l.slice(0, 3) + '****' + l.slice(-3);
}
