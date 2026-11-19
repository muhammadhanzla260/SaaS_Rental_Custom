'use client';

import { Check, Eye, EyeOff } from 'lucide-react';
import { useId, useState } from 'react';
import { cx, Input } from '@/components/kit';
import type { AuthCopy } from '@/lib/auth-copy';

/** What a new password must have (sign-up and reset). Sign-in never checks these. */
export function passwordRules(pw: string) {
  return { len: pw.length >= 8, mix: /[0-9]|[^A-Za-z0-9]/.test(pw), case: /[A-Z]/.test(pw) };
}
export const passwordOk = (pw: string) => Object.values(passwordRules(pw)).every(Boolean);

/** Password input with a Show/Hide button (DR-04, WCAG 3.3.8), and the live rule list for a new password. */
export function PasswordField({
  id, value, onChange, copy, isNew = false, invalid, autoFocus,
}: { id: string; value: string; onChange: (v: string) => void; copy: AuthCopy; isNew?: boolean; invalid?: boolean; autoFocus?: boolean }) {
  const [shown, setShown] = useState(false);
  const rulesId = useId();
  const r = passwordRules(value);
  return (
    <div>
      <div className="relative">
        <Input
          id={id}
          type={shown ? 'text' : 'password'}
          autoComplete={isNew ? 'new-password' : 'current-password'}
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          invalid={invalid}
          aria-describedby={isNew ? rulesId : undefined}
          className="h-12 pe-14 text-base"
          dir="ltr"
        />
        <button
          type="button"
          onClick={() => setShown((s) => !s)}
          aria-label={shown ? copy.hide : copy.show}
          aria-pressed={shown}
          className="absolute inset-y-0 end-0 grid w-12 place-items-center rounded-e-[inherit] text-fg-2 hover:text-fg"
        >
          {shown ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
        </button>
      </div>
      {isNew && (
        <div id={rulesId} className="mt-2.5">
          <p className="text-[13px] font-medium text-fg-2">{copy.pwRules}</p>
          <ul className="mt-1 grid gap-1 text-[13px]" aria-live="polite">
            {([['len', copy.pwLen], ['mix', copy.pwMix], ['case', copy.pwCase]] as const).map(([k, label]) => (
              <li key={k} className={cx('flex items-center gap-1.5', r[k] ? 'text-success' : 'text-fg-2')}>
                <span className={cx('grid size-4 place-items-center rounded-full border', r[k] ? 'border-success bg-success text-white' : 'border-line')} aria-hidden="true">
                  {r[k] && <Check className="size-3" strokeWidth={3} />}
                </span>
                <span>{label}</span>
                <span className="sr-only">{r[k] ? '(done)' : '(not yet)'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
