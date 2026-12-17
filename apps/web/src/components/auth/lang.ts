import 'server-only';
import { cookies } from 'next/headers';
import { AUTH_COPY, authLangOf, type AuthLang } from '@/lib/auth-copy';

/** The auth screens' language from the rh_lang cookie (server). */
export async function authLang(arabic = false): Promise<{ lang: AuthLang; copy: (typeof AUTH_COPY)['en'] }> {
  // Arabic is offered with the car rental pitch only (QA F-11); everywhere else the screens are English.
  const lang = arabic ? authLangOf((await cookies()).get('rh_lang')?.value) : 'en';
  return { lang, copy: AUTH_COPY[lang] };
}
