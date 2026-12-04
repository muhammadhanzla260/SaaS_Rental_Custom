/**
 * Language and direction (plan section 12). Messages are ICU-style strings in per-locale catalogs:
 *   "Hello {name}"   "{count, plural, one {# car} other {# cars}}"   "{kind, select, company {Company} other {Person}}"
 * Lookup falls back ar-AE → ar → en, so a missing translation shows English instead of a key.
 * Arabic catalogs are researched first drafts, marked for review by a native speaker before GA.
 *
 * Pure: runs in the browser and on the server. Layout direction uses logical CSS (ms-/pe-/start-/end-),
 * so switching `dir` mirrors the interface without separate styles.
 */

export const SUPPORTED_LOCALES = ['en-US', 'en-AE', 'ar-AE', 'ar-QA', 'ar-OM'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

const RTL_LANGS = new Set(['ar', 'he', 'fa', 'ur']);

export function languageOf(locale: string): string {
  return locale.split(/[-_]/)[0]!.toLowerCase();
}

export function textDirection(locale: string): 'ltr' | 'rtl' {
  return RTL_LANGS.has(languageOf(locale)) ? 'rtl' : 'ltr';
}

export type Catalog = Readonly<Record<string, string>>;

/** Fallback chain for a locale: exact, language, English. */
export function localeChain(locale: string): string[] {
  const chain = [locale, languageOf(locale), 'en'];
  return [...new Set(chain)];
}

export class MessageFormatError extends Error {}

type Vars = Readonly<Record<string, string | number | null | undefined>>;

type Node =
  | { t: 'text'; v: string }
  | { t: 'hash' }
  | { t: 'arg'; name: string }
  | { t: 'choice'; kind: 'plural' | 'select'; name: string; options: Map<string, Node[]> };

/** Parse an ICU-style pattern. Every step advances or throws, so bad input can't loop. */
function parsePattern(s: string): Node[] {
  const fail = (msg: string, at: number): never => {
    throw new MessageFormatError(`${msg} at ${at} in "${s}"`);
  };
  const readUntil = (j: number, stops: string): [string, number] => {
    let out = '';
    while (j < s.length && !stops.includes(s[j]!)) out += s[j++];
    if (j >= s.length) fail('Unclosed {', j);
    return [out.trim(), j];
  };
  const skipWs = (j: number) => {
    while (j < s.length && /\s/.test(s[j]!)) j++;
    return j;
  };
  const parse = (i: number, inPlural: boolean): [Node[], number] => {
    const nodes: Node[] = [];
    let text = '';
    const flush = () => {
      if (text) nodes.push({ t: 'text', v: text });
      text = '';
    };
    while (i < s.length) {
      const c = s[i]!;
      if (c === '}') break;
      if (c === "'" && s[i + 1] === "'") {
        text += "'";
        i += 2;
      } else if (c === '#' && inPlural) {
        flush();
        nodes.push({ t: 'hash' });
        i++;
      } else if (c === '{') {
        flush();
        const [name, a] = readUntil(i + 1, ',}');
        if (!name) fail('Empty argument', i);
        if (s[a] === '}') {
          nodes.push({ t: 'arg', name });
          i = a + 1;
          continue;
        }
        const [kind, b] = readUntil(a + 1, ',}');
        if (kind !== 'plural' && kind !== 'select') fail(`Unknown argument type "${kind}"`, a);
        if (s[b] !== ',') fail('Expected options', b);
        const options = new Map<string, Node[]>();
        let j = b + 1;
        for (;;) {
          j = skipWs(j);
          if (j >= s.length) fail('Unclosed {', j);
          if (s[j] === '}') {
            j++;
            break;
          }
          let key = '';
          while (j < s.length && s[j] !== '{' && !/\s/.test(s[j]!) && s[j] !== '}') key += s[j++];
          j = skipWs(j);
          if (!key || s[j] !== '{') fail('Expected {message} after an option', j);
          const [body, k] = parse(j + 1, kind === 'plural' || inPlural);
          if (s[k] !== '}') fail('Unclosed option', k);
          options.set(key, body);
          j = k + 1;
        }
        nodes.push({ t: 'choice', kind: kind as 'plural' | 'select', name, options });
        i = j;
      } else {
        text += c;
        i++;
      }
    }
    flush();
    return [nodes, i];
  };
  const [nodes, end] = parse(0, false);
  if (end < s.length) fail('Unexpected }', end);
  return nodes;
}

/** Format one ICU-style message (placeholders, plural with # and =n, select). */
export function formatMessage(pattern: string, vars: Vars = {}, locale = 'en'): string {
  const num = new Intl.NumberFormat(locale);
  const render = (nodes: Node[], hash: number | null): string =>
    nodes
      .map((n) => {
        if (n.t === 'text') return n.v;
        if (n.t === 'hash') return hash === null ? '#' : num.format(hash);
        const v = vars[n.name];
        if (n.t === 'arg') return v === undefined || v === null ? '' : typeof v === 'number' ? num.format(v) : v;
        if (n.kind === 'plural') {
          const count = Number(v ?? 0);
          const body = n.options.get(`=${count}`) ?? n.options.get(new Intl.PluralRules(locale).select(count)) ?? n.options.get('other') ?? [];
          return render(body, count);
        }
        return render(n.options.get(String(v)) ?? n.options.get('other') ?? [], hash);
      })
      .join('');
  return render(parsePattern(pattern), null);
}

/** A translator over catalogs keyed by locale or language ("en", "ar", "ar-AE"). */
export function createTranslator(catalogs: Readonly<Record<string, Catalog>>, locale: string) {
  const chain = localeChain(locale);
  return function t(key: string, vars?: Vars): string {
    for (const l of chain) {
      const m = catalogs[l]?.[key];
      if (m !== undefined) return formatMessage(m, vars, l === 'en' ? 'en' : locale);
    }
    return key;
  };
}

/** Keys present in English but missing in another catalog (for a CI check and the translator's to-do list). */
export function missingKeys(catalogs: Readonly<Record<string, Catalog>>, lang: string): string[] {
  const en = catalogs.en ?? {};
  const other = catalogs[lang] ?? {};
  return Object.keys(en).filter((k) => !(k in other)).sort();
}

/** Starter catalog: the shell and sign-in. Arabic is a first draft for native review (status: verify). */
export const SHELL_MESSAGES: Readonly<Record<string, Catalog>> = {
  en: {
    'shell.skip': 'Skip to content',
    'shell.signOut': 'Sign out',
    'shell.security': 'Account security',
    'nav.home': 'Home',
    'nav.approvals': 'Approvals',
    'nav.orders': 'Orders',
    'nav.calendar': 'Calendar',
    'nav.customers': 'Customers',
    'nav.settings': 'Settings',
    'approvals.waiting': '{count, plural, =0 {Nothing is waiting} one {# request waiting} other {# requests waiting}}',
    'cars.count': '{count, plural, one {# car} other {# cars}}',
    'signin.title': 'Sign in',
    'signin.twoStep': 'Two-step verification',
  },
  ar: {
    'shell.skip': 'انتقل إلى المحتوى',
    'shell.signOut': 'تسجيل الخروج',
    'shell.security': 'أمان الحساب',
    'nav.home': 'الرئيسية',
    'nav.approvals': 'الموافقات',
    'nav.orders': 'الحجوزات',
    'nav.calendar': 'التقويم',
    'nav.customers': 'العملاء',
    'nav.settings': 'الإعدادات',
    'approvals.waiting': '{count, plural, =0 {لا توجد طلبات معلّقة} one {طلب واحد معلّق} two {طلبان معلّقان} few {# طلبات معلّقة} many {# طلبًا معلّقًا} other {# طلب معلّق}}',
    'cars.count': '{count, plural, one {سيارة واحدة} two {سيارتان} few {# سيارات} many {# سيارة} other {# سيارة}}',
    'signin.title': 'تسجيل الدخول',
    'signin.twoStep': 'التحقق بخطوتين',
  },
};
