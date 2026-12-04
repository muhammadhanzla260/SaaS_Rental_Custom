'use client';

import { Languages } from 'lucide-react';
import { useRouter } from 'next/navigation';
import type { AuthLang } from '@/lib/auth-copy';
import { AUTH_COPY } from '@/lib/auth-copy';

/** English / العربية on the auth screens; remembered for a year. */
export function LangSwitch({ lang }: { lang: AuthLang }) {
  const router = useRouter();
  const other: AuthLang = lang === 'ar' ? 'en' : 'ar';
  return (
    <button
      type="button"
      lang={other}
      onClick={() => { document.cookie = `rh_lang=${other}; path=/; max-age=31536000; samesite=lax`; router.refresh(); }}
      className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line px-4 text-sm font-semibold text-fg hover:bg-surface-2"
      data-testid="lang-switch"
    >
      <Languages className="size-4" aria-hidden="true" /> {AUTH_COPY[lang].switchLang}
    </button>
  );
}
