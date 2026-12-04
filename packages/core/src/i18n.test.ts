import { describe, expect, it } from 'vitest';
import { createTranslator, formatMessage, localeChain, missingKeys, SHELL_MESSAGES, textDirection } from './i18n';

describe('i18n', () => {
  it('knows text direction', () => {
    expect(textDirection('ar-AE')).toBe('rtl');
    expect(textDirection('ar')).toBe('rtl');
    expect(textDirection('en-AE')).toBe('ltr');
    expect(localeChain('ar-QA')).toEqual(['ar-QA', 'ar', 'en']);
  });

  it('formats placeholders, plurals (with =n and #) and selects', () => {
    expect(formatMessage('Hello {name}', { name: 'Sara' })).toBe('Hello Sara');
    const p = '{count, plural, =0 {none} one {# car} other {# cars}}';
    expect(formatMessage(p, { count: 0 })).toBe('none');
    expect(formatMessage(p, { count: 1 })).toBe('1 car');
    expect(formatMessage(p, { count: 1200 })).toBe('1,200 cars');
    expect(formatMessage('{kind, select, company {Company {name}} other {Person}}', { kind: 'company', name: 'Acme' })).toBe('Company Acme');
    expect(formatMessage("It''s {n}", { n: 3 })).toBe("It's 3");
    expect(() => formatMessage('Hello {name')).toThrow();
  });

  it('uses Arabic plural categories', () => {
    const t = createTranslator(SHELL_MESSAGES, 'ar-AE');
    expect(t('cars.count', { count: 1 })).toBe('سيارة واحدة');
    expect(t('cars.count', { count: 2 })).toBe('سيارتان');
    expect(t('cars.count', { count: 3 })).toMatch(/سيارات$/);
    expect(t('nav.home')).toBe('الرئيسية');
  });

  it('falls back to English, then to the key', () => {
    const t = createTranslator({ en: { a: 'A {x}' }, ar: {} }, 'ar-OM');
    expect(t('a', { x: 1 })).toBe('A 1');
    expect(t('missing.key')).toBe('missing.key');
  });

  it('every English shell message has an Arabic draft', () => {
    expect(missingKeys(SHELL_MESSAGES, 'ar')).toEqual([]);
    for (const [k, v] of Object.entries(SHELL_MESSAGES.ar!)) expect(() => formatMessage(v, { count: 5 }, 'ar'), k).not.toThrow();
  });
});
