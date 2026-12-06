'use client';

import { useRouter } from 'next/navigation';
import { Copy, Download, ShieldCheck, ShieldOff } from 'lucide-react';
import { useMemo, useRef, useState, useTransition, type FormEvent } from 'react';
import { renderSVG } from 'uqr';
import { Button, Card, Field, Input, Notice, Pill, useToast } from '@/components/kit';
import { authClient } from '@/lib/auth-client';

type Stage = 'idle' | 'password' | 'scan' | 'codes' | 'disable';

/** Two-step verification: switch on (password → scan → confirm a code → save backup codes) or off. */
export function SecurityView({ enabled, requirement, forced, next }: { enabled: boolean; requirement: 'required' | 'suggested' | 'none'; forced: boolean; next: string }) {
  const router = useRouter();
  const toast = useToast();
  const [stage, setStage] = useState<Stage>('idle');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [uri, setUri] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // One submit at a time: a double click (or Enter, then a click) must not send the same code twice.
  const busy = useRef(false);
  const once = (fn: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    start(async () => {
      try { await fn(); } finally { busy.current = false; }
    });
  };
  const secret = useMemo(() => (uri ? (new URL(uri).searchParams.get('secret') ?? '') : ''), [uri]);
  const qr = useMemo(() => (uri ? renderSVG(uri, { border: 2 }) : ''), [uri]);
  const isOn = enabled || stage === 'codes';

  const begin = (e: FormEvent) => {
    e.preventDefault();
    once(async () => {
      setError(null);
      const r = await authClient.twoFactor.enable({ password, issuer: 'Rent Hatch' });
      if (r.error || !r.data || r.data.method !== 'totp') {
        setError(r.error?.status === 429 ? 'Too many attempts. Wait a minute.' : 'That password is not right.');
        return;
      }
      setPassword('');
      setUri(r.data.totpURI);
      setBackupCodes(r.data.backupCodes);
      setStage('scan');
    });
  };

  const confirm = (e: FormEvent) => {
    e.preventDefault();
    once(async () => {
      setError(null);
      const r = await authClient.twoFactor.verifyTotp({ code: code.replace(/\D/g, '') });
      if (r.error) {
        setError('That code is not right. Check the time on your phone and try the newest code.');
        return;
      }
      setCode('');
      setStage('codes');
    });
  };

  const turnOff = (e: FormEvent) => {
    e.preventDefault();
    once(async () => {
      setError(null);
      const r = await authClient.twoFactor.disable({ password });
      if (r.error) {
        setError('That password is not right.');
        return;
      }
      setPassword('');
      setStage('idle');
      toast('Two-step verification is off');
      router.refresh();
    });
  };

  const cancel = () => {
    setStage('idle');
    setPassword('');
    setError(null);
  };

  const codesText = `Rent Hatch backup codes\nEach code works once. Keep them somewhere safe.\n\n${backupCodes.join('\n')}\n`;

  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([codesText], { type: 'text/plain' }));
    a.download = 'rent-hatch-backup-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="mt-7 flex flex-col gap-4">
      {forced && (
        <Notice kind="warning">
          Your role (owner or admin) can move money and manage people, so two-step verification is required before you continue.
        </Notice>
      )}
      {!forced && !enabled && requirement !== 'none' && stage === 'idle' && (
        <Notice kind="info">Owners and admins should use two-step verification. It will be required before go-live.</Notice>
      )}

      <Card className="flex flex-col gap-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-fg">Two-step verification</h2>
            <p className="mt-1 text-sm text-fg-2">
              After your password, sign-in asks for a 6-digit code from an authenticator app (Google Authenticator, 1Password, Microsoft Authenticator and others).
            </p>
          </div>
          <Pill tone={isOn ? 'success' : 'neutral'}>{isOn ? 'On' : 'Off'}</Pill>
        </div>

        {error && <Notice kind="danger">{error}</Notice>}

        {stage === 'idle' && !enabled && (
          <Button icon={<ShieldCheck className="size-4" />} onClick={() => setStage('password')} className="self-start">
            Set up two-step verification
          </Button>
        )}
        {stage === 'idle' && enabled && (
          <Button variant="secondary" icon={<ShieldOff className="size-4" />} onClick={() => setStage('disable')} className="self-start" disabled={requirement === 'required'}>
            Turn off
          </Button>
        )}
        {stage === 'idle' && enabled && requirement === 'required' && <p className="text-[13px] text-fg-3">Your role requires it, so it cannot be turned off.</p>}

        {(stage === 'password' || stage === 'disable') && (
          <form onSubmit={stage === 'password' ? begin : turnOff} className="flex flex-col gap-3">
            <Field label="Confirm your password" htmlFor="sec-pass">
              <Input id="sec-pass" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <div className="flex gap-2">
              <Button type="submit" pending={pending} disabled={!password} variant={stage === 'disable' ? 'danger' : 'primary'}>
                {stage === 'disable' ? 'Turn off two-step verification' : 'Continue'}
              </Button>
              <Button variant="ghost" onClick={cancel}>
                Cancel
              </Button>
            </div>
          </form>
        )}

        {stage === 'scan' && (
          <form onSubmit={confirm} className="flex flex-col gap-4">
            <p className="text-sm text-fg">1. Scan this code with your authenticator app.</p>
            <div
              className="self-start rounded-xl bg-white p-2"
              role="img"
              aria-label="QR code for your authenticator app"
              style={{ width: 200, height: 200 }}
              dangerouslySetInnerHTML={{ __html: qr }}
            />
            <p className="text-[13px] text-fg-2">
              No camera? Enter this key instead: <span className="mono select-all break-all text-fg" data-testid="totp-secret">{secret}</span>
            </p>
            <Field label="2. Enter the 6-digit code it shows" htmlFor="sec-code">
              <Input id="sec-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} mono value={code} onChange={(e) => setCode(e.target.value)} className="max-w-[180px] text-lg tracking-[0.2em]" />
            </Field>
            <Button type="submit" pending={pending} disabled={code.replace(/\D/g, '').length !== 6} className="self-start">
              Confirm and switch on
            </Button>
          </form>
        )}

        {stage === 'codes' && (
          <div className="flex flex-col gap-3">
            <Notice kind="success">Two-step verification is on.</Notice>
            <p className="text-sm text-fg">Save these backup codes. If you lose your phone, each one signs you in once. They are shown only now.</p>
            <ul className="mono grid grid-cols-2 gap-x-6 gap-y-1 rounded-[var(--radius-control)] bg-sunken p-3 text-[14px] text-fg" data-testid="backup-codes">
              {backupCodes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                icon={<Copy className="size-4" />}
                onClick={() => {
                  void navigator.clipboard.writeText(codesText);
                  toast('Copied');
                }}
              >
                Copy
              </Button>
              <Button variant="secondary" icon={<Download className="size-4" />} onClick={download}>
                Download
              </Button>
              <Button
                onClick={() => {
                  router.push(next);
                  router.refresh();
                }}
              >
                I saved them, continue
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
