'use client';

import { ChevronRight, LifeBuoy } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Avatar, Card, EmptyState, LinkButton, useToast } from '@rental/ui';
import { supportOpenCoachAction } from '@/server/actions/platform';
import { EndSupportButton } from '../../[tenant]/end-support-button';

type Choice = { id: string; name: string; email: string; image: string | null; role: 'coach' | 'crew' };

/** The red strip on every portal page during a platform support session: who you are working as, switch, end. */
export function SupportBar({ slug, mode, reason, coachName }: { slug: string; mode: 'view' | 'fix'; reason: string; coachName: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div role="status" className="relative z-40 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-danger px-4 py-2 text-center text-[12px] font-semibold text-white dark:text-night">
      <span>
        Support session · {mode === 'fix' ? 'fix mode: changes are real' : 'read-only'}
        {coachName ? ` · working as ${coachName}` : ''} · every action is audited. Reason: {reason}
      </span>
      {coachName && (
        <button
          type="button"
          disabled={pending}
          onClick={() => start(async () => { await supportOpenCoachAction(slug, null); router.push(`/coach/${slug}`); router.refresh(); })}
          className="rounded-md bg-white/20 px-2.5 py-1 text-xs font-bold hover:bg-white/30 disabled:opacity-60"
        >
          {pending ? 'Switching…' : 'Switch coach'}
        </button>
      )}
      <EndSupportButton />
    </div>
  );
}

/** A support session in the coach portal picks whose portal to open. */
export function SupportCoachPicker({ slug, choices }: { slug: string; choices: Choice[] }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function open(id: string) {
    setBusy(id);
    const r = await supportOpenCoachAction(slug, id);
    setBusy(null);
    if (!r.ok) return toast(r.error, 'error');
    router.refresh();
  }

  if (!choices.length) {
    return (
      <Card>
        <EmptyState
          icon={<LifeBuoy className="size-6" />}
          title="No coaches or crew yet"
          sub="This workspace has no active coach or crew members, so there is no coach portal to open."
          action={<LinkButton href={`/${slug}`} variant="secondary">Back to the workspace</LinkButton>}
        />
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h1 className="font-display text-xl font-bold text-fg">Open a coach&apos;s portal</h1>
        <p className="mt-1 text-[13px] text-fg-2">
          You will see exactly what they see: their orders, checklists and hours. In fix mode you can save checklists and photos for them.
          En route, arrival, clocking in and payments on site stay with the coach&apos;s own phone.
        </p>
      </div>
      <Card className="divide-y divide-subtle">
        {choices.map((c) => (
          <button
            key={c.id}
            type="button"
            disabled={!!busy}
            onClick={() => open(c.id)}
            className="flex w-full items-center gap-3 px-4 py-3 text-start hover:bg-sunken disabled:opacity-60"
          >
            <Avatar name={c.name} src={c.image} size={36} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-fg">{c.name}</span>
              <span className="block truncate text-[12px] text-fg-3">{c.role === 'coach' ? 'Coach' : 'Crew'} · {c.email}</span>
            </span>
            <span className="shrink-0 text-[12px] font-semibold text-accent-text">{busy === c.id ? 'Opening…' : <ChevronRight className="size-4" />}</span>
          </button>
        ))}
      </Card>
    </div>
  );
}
