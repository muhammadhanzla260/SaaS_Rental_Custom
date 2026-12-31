'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Camera, ImagePlus, X } from 'lucide-react';
import { Button, Input, Select, shrinkImage, UPLOAD_MAX_BYTES, UPLOAD_TOTAL_TOO_BIG } from '@rental/ui';
import { requestRepairAction } from '../../actions';

const MAX = 3;
/** A photo is made small on the phone (about 300 KB) so it sends quickly on mobile data. */
const small = (f: File) => shrinkImage(f, 1600, 400 * 1024, Math.floor(UPLOAD_MAX_BYTES / MAX));

/**
 * Built for a phone held in one hand: photo first, one line about the problem, send. Photos are shrunk as
 * they are taken, not when sending. If the signal drops nothing is lost, and sending again never makes a
 * second ticket (the request key is made once per form).
 */
export function RepairForm({ slug, categories }: { slug: string; categories: { value: string; label: string }[] }) {
  const router = useRouter();
  const key = useRef('');
  const [photos, setPhotos] = useState<{ file: File; url: string }[]>([]);
  const [reading, setReading] = useState(false);
  const [sending, setSending] = useState(false);
  const [urgent, setUrgent] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  async function add(list: FileList | null) {
    const picked = Array.from(list ?? []);
    if (!picked.length) return;
    setError(picked.length > MAX - photos.length ? `Up to ${MAX} photos. The extra ones were left out.` : null);
    setReading(true);
    const next = await Promise.all(picked.slice(0, MAX - photos.length).map(async (f) => {
      const file = await small(f);
      const url = URL.createObjectURL(file);
      urls.current.push(url);
      return { file, url };
    }));
    setPhotos((p) => [...p, ...next].slice(0, MAX));
    setReading(false);
  }

  async function send(form: HTMLFormElement) {
    if (sending) return;
    if (!photos.length) return setError('Take a photo of the problem first.');
    if (urgent === null) return setError('Tell us if it is urgent.');
    if (photos.reduce((n, p) => n + p.file.size, 0) > UPLOAD_MAX_BYTES) return setError(UPLOAD_TOTAL_TOO_BIG);
    key.current ||= newKey();
    const data = new FormData(form);
    data.delete('camera');
    data.delete('library');
    data.set('urgent', urgent ? 'on' : '');
    data.set('requestKey', key.current);
    for (const p of photos) data.append('photos', p.file);
    setSending(true);
    setError(null);
    try {
      const r = await requestRepairAction(slug, data);
      if (r.ok && r.data) return router.push(`/tenant/${slug}/repairs/${r.data.id}?sent=1`);
      setError(r.ok ? 'Please try again.' : r.error);
    } catch {
      setError('It did not go through. Check your signal and press Send again. Your photos are still here.');
    }
    setSending(false);
  }

  return (
    <form className="flex flex-col gap-5 pb-28 text-base" data-testid="repair-form" noValidate onSubmit={(e) => {
      e.preventDefault();
      const bad = e.currentTarget.querySelector<HTMLInputElement>('input[name="title"]');
      if (photos.length && (bad?.value.trim().length ?? 0) < 3) { setError('Say in a few words what is wrong.'); bad?.focus(); return; }
      void send(e.currentTarget);
    }}>
      <section className="flex flex-col gap-3">
        <h2 className="font-semibold">1. Photo of the problem</h2>
        {photos.length > 0 && (
          <ul className="grid grid-cols-3 gap-2" data-testid="photo-previews">
            {photos.map((p, i) => (
              <li key={p.url} className="relative aspect-square overflow-hidden rounded-xl border border-subtle">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.url} alt={`Photo ${i + 1}`} className="size-full object-cover" />
                <button type="button" aria-label={`Remove photo ${i + 1}`} disabled={sending} onClick={() => setPhotos((x) => x.filter((y) => y.url !== p.url))}
                  className="absolute end-1 top-1 grid size-11 place-items-center rounded-full bg-black/60 text-white"><X className="size-5" aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        )}
        {photos.length < MAX && (
          <div className="grid grid-cols-2 gap-2">
            <Pick name="camera" capture icon={<Camera className="size-6" aria-hidden="true" />} label={photos.length ? 'Take another' : 'Take a photo'} onPick={add} strong={!photos.length} />
            <Pick name="library" icon={<ImagePlus className="size-6" aria-hidden="true" />} label="From my phone" onPick={add} />
          </div>
        )}
        <p className="text-sm text-fg-3" aria-live="polite">{reading ? 'Getting the photo ready…' : `Needed. Up to ${MAX}: one close up, one from further back.`}</p>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-semibold">2. What is wrong?</h2>
        <label className="flex flex-col gap-1.5 text-sm font-semibold">In a few words
          <Input name="title" maxLength={200} placeholder="Kitchen sink is leaking" className="h-12 text-base font-normal" enterKeyHint="done" autoComplete="off" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-semibold">Kind of problem
          <Select name="category" defaultValue="general" className="h-12 text-base font-normal">{categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</Select>
        </label>
      </section>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-semibold">3. Is it urgent?</legend>
        <Choice checked={urgent === true} onChange={() => { setUrgent(true); setError(null); }} title="Yes, it cannot wait" sub="No water, no heat or AC in extreme weather, a spreading leak, a door that will not lock" />
        <Choice checked={urgent === false} onChange={() => { setUrgent(false); setError(null); }} title="No, it can wait a few days" />
      </fieldset>

      <section className="flex flex-col gap-3">
        <label className="flex min-h-12 items-center gap-3 rounded-xl border border-subtle p-3"><input type="checkbox" name="enter" className="size-5 shrink-0" /> <span>The repair person may come in if I am not home</span></label>
        <details className="rounded-xl border border-subtle p-3">
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold">Add more detail (optional)</summary>
          <label className="mt-2 flex flex-col gap-1.5 text-sm font-semibold">More about the problem
            <textarea name="description" rows={3} maxLength={4000} className="rounded-lg border border-subtle bg-surface px-3 py-2 text-base font-normal" />
          </label>
          <label className="mt-3 flex flex-col gap-1.5 text-sm font-semibold">Getting in: pets, gate code, best times
            <Input name="entryNote" maxLength={1000} className="h-12 text-base font-normal" />
          </label>
        </details>
      </section>

      {/* Always under the thumb. */}
      <div className="fixed inset-x-0 bottom-0 z-10 border-t border-subtle bg-surface px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
        <div className="mx-auto flex max-w-[560px] flex-col gap-2">
          {error && <p role="alert" className="text-sm font-medium text-danger">{error}</p>}
          <Button type="submit" size="lg" pending={sending || reading} className="w-full">{sending ? 'Sending…' : 'Send'}</Button>
        </div>
      </div>
    </form>
  );
}

/** crypto.randomUUID is missing on plain http and older phones. */
function newKey() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Two buttons, because some phones offer only the photo library, and some only the camera, from one. */
function Pick({ name, label, icon, capture, strong, onPick }: { name: string; label: string; icon: ReactNode; capture?: boolean; strong?: boolean; onPick: (f: FileList | null) => Promise<void> }) {
  return (
    <label className={`flex min-h-24 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 p-3 text-center font-semibold focus-within:outline focus-within:outline-2 focus-within:outline-accent ${strong ? 'border-accent text-accent-text' : 'border-subtle'}`}>
      {icon}{label}
      <input type="file" name={name} accept="image/*" capture={capture ? 'environment' : undefined} multiple={!capture} className="sr-only"
        onChange={(e) => { const input = e.currentTarget; void onPick(input.files).finally(() => { input.value = ''; }); }} />
    </label>
  );
}

function Choice({ checked, onChange, title, sub }: { checked: boolean; onChange: () => void; title: string; sub?: string }) {
  return (
    <label className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border-2 p-3 ${checked ? 'border-accent' : 'border-subtle'}`}>
      <input type="radio" name="urgentChoice" checked={checked} onChange={onChange} className="size-5 shrink-0" />
      <span><span className="font-semibold">{title}</span>{sub && <span className="block text-sm text-fg-3">{sub}</span>}</span>
    </label>
  );
}
