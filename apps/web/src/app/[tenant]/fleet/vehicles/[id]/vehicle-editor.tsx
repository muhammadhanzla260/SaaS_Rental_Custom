'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition, type FormEvent } from 'react';
import { Button, Card, useToast } from '@/components/kit';
import { updateVehicleAction } from '@/server/actions/cars';
import { VehicleFields, type VehicleFormValues } from '../../vehicle-form';

export function VehicleEditor({ slug, id, initial, canEdit, classes, locations, currency }: { slug: string; id: string; initial: VehicleFormValues; canEdit: boolean; classes: { id: string; label: string }[]; locations: { id: string; label: string }[]; currency: string }) {
  const router = useRouter();
  const toast = useToast();
  const [v, setV] = useState(initial);
  const [pending, start] = useTransition();
  const dirty = JSON.stringify(v) !== JSON.stringify(initial);
  const save = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await updateVehicleAction(slug, id, v);
      if (!r.ok) return toast(r.error, 'error');
      toast(r.message ?? 'Saved');
      router.refresh();
    });
  };
  return (
    <form onSubmit={save}>
      <Card className="p-5">
        <fieldset disabled={!canEdit} className="contents">
          <VehicleFields v={v} set={(patch) => setV((x) => ({ ...x, ...patch }))} classes={classes} locations={locations} currency={currency} idPrefix="ve" />
        </fieldset>
      </Card>
      {canEdit && (
        <div className="sticky bottom-0 mt-4 flex justify-end gap-2 bg-canvas/90 py-3 backdrop-blur">
          <Button variant="ghost" disabled={!dirty || pending} onClick={() => setV(initial)}>Discard changes</Button>
          <Button type="submit" pending={pending} disabled={!dirty}>Save car</Button>
        </div>
      )}
    </form>
  );
}
