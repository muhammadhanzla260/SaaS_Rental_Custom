import 'server-only';
import { cookies } from 'next/headers';
import { AUTH_COPY, authLangOf, type AuthLang } from '@/lib/auth-copy';

/** The auth screens' language from the rh_lang cookie (server). */
export async function authLang(): Promise<{ lang: AuthLang; copy: (typeof AUTH_COPY)['en'] }> {
  const lang = authLangOf((await cookies()).get('rh_lang')?.value);
  return { lang, copy: AUTH_COPY[lang] };
}
