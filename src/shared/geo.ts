/** Default locale for a country (ISO 3166-1 alpha-2). Used to suggest settings from a proxy's location. */
const LOCALES: Record<string, string> = {
  US: 'en-US', GB: 'en-GB', CA: 'en-CA', AU: 'en-AU', NZ: 'en-NZ', IE: 'en-IE', IN: 'en-IN', NG: 'en-NG',
  ZA: 'en-ZA', KE: 'en-KE', GH: 'en-GH', SG: 'en-SG', PH: 'en-PH',
  DE: 'de-DE', AT: 'de-AT', CH: 'de-CH', FR: 'fr-FR', BE: 'fr-BE', ES: 'es-ES', MX: 'es-MX', AR: 'es-AR',
  CO: 'es-CO', CL: 'es-CL', IT: 'it-IT', NL: 'nl-NL', PT: 'pt-PT', BR: 'pt-BR', PL: 'pl-PL', SE: 'sv-SE',
  NO: 'nb-NO', DK: 'da-DK', FI: 'fi-FI', CZ: 'cs-CZ', RO: 'ro-RO', HU: 'hu-HU', GR: 'el-GR', TR: 'tr-TR',
  UA: 'uk-UA', RU: 'ru-RU', IL: 'he-IL', AE: 'ar-AE', SA: 'ar-SA', EG: 'ar-EG', JP: 'ja-JP', KR: 'ko-KR',
  CN: 'zh-CN', TW: 'zh-TW', HK: 'zh-HK', TH: 'th-TH', VN: 'vi-VN', ID: 'id-ID', MY: 'ms-MY'
}

export const localeForCountry = (cc: string | undefined): string | undefined =>
  cc ? LOCALES[cc.toUpperCase()] : undefined

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export function isValidLocale(locale: string): boolean {
  try {
    return Intl.getCanonicalLocales(locale).length === 1
  } catch {
    return false
  }
}
