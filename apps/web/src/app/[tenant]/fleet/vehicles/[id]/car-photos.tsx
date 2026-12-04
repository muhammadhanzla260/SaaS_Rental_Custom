'use client';

import { Camera, ImagePlus, Star, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useTransition } from 'react';
import { Button, Card, CardHeader, useToast } from '@/components/kit';
import { fileUrl } from '@/lib/urls';
import { addVehiclePhotosAction, coverVehiclePhotoAction, removeVehiclePhotoAction, useAsModelPhotoAction } from '@/server/actions/cars';

const MAX = 8;

/** A car's photos: add (several at once, or straight from the phone camera), choose the cover, use one for the model, remove. */
export function CarPhotos({
  slug, tenantId, vehicleId, photos, modelPhoto, modelLabel, canEdit,
}: { slug: string; tenantId: string; vehicleId: string; photos: string[]; modelPhoto: string | null; modelLabel: string; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  const run = (fn: () => Promise<{ ok: boolean; error?: string; message?: string }>) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return toast(r.error ?? 'Could not save', 'error');
      toast(r.message ?? 'Saved');
      router.refresh();
    });

  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    const fd = new FormData();
    for (const f of [...files].slice(0, MAX - photos.length)) fd.append('photos', f);
    run(() => addVehiclePhotosAction(slug, vehicleId, fd));
    if (input.current) input.current.value = '';
  };

  return (
    <Card className="flex flex-col gap-4 p-5" data-testid="car-photos">
      <CardHeader
        title="Photos"
        sub={`Up to ${MAX}. The cover shows in the fleet, on the class page and on booking pages.${modelPhoto && !photos.length ? ` Showing the ${modelLabel} photo until this car has its own.` : ''}`}
        actions={canEdit && photos.length < MAX ? (
          <>
            <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/heic" multiple className="sr-only" id="car-photo-input" onChange={(e) => upload(e.target.files)} />
            <Button size="sm" icon={<ImagePlus className="size-4" />} pending={pending} onClick={() => input.current?.click()}>Add photos</Button>
          </>
        ) : undefined}
      />
      {photos.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-[var(--radius-control)] border border-dashed border-subtle p-6 text-center text-sm text-fg-2">
          <Camera className="size-6 text-fg-3" aria-hidden="true" />
          No photos of this car yet. Until you add one, it shows an illustration of its body type in its colour.
        </div>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {photos.map((p, i) => (
            <li key={p} className="flex flex-col gap-1.5">
              <span className="relative block aspect-[4/3] overflow-hidden rounded-[10px] bg-sunken">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={fileUrl(tenantId, p)!} alt={`Photo ${i + 1}`} className="size-full object-cover" />
                {i === 0 && <span className="absolute start-1.5 top-1.5 rounded-full bg-night/80 px-2 py-0.5 text-[11px] font-semibold text-white">Cover</span>}
                {modelPhoto === p && <span className="absolute end-1.5 top-1.5 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-on-accent">Model photo</span>}
              </span>
              {canEdit && (
                <span className="flex flex-wrap gap-1">
                  {i > 0 && <Button size="sm" variant="ghost" icon={<Star className="size-3.5" />} disabled={pending} onClick={() => run(() => coverVehiclePhotoAction(slug, vehicleId, p))}>Make cover</Button>}
                  {modelPhoto !== p && <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => useAsModelPhotoAction(slug, vehicleId, p))}>Use for every {modelLabel}</Button>}
                  <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} aria-label={`Remove photo ${i + 1}`} disabled={pending} onClick={() => run(() => removeVehiclePhotoAction(slug, vehicleId, p))}>Remove</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
