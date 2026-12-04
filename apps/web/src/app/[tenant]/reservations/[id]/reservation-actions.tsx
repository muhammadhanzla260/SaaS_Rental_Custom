'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button, Field, Modal, Notice, Textarea, useToast } from '@/components/kit';
import { cancelReservationAction, confirmReservationAction } from '@/server/actions/cars';

export function ReservationActions({ slug, id, canConfirm, canCancel, holdExpiresAt }: { slug: string; id: string; canConfirm: boolean; canCancel: boolean; holdExpiresAt: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  if (!canConfirm && !canCancel) return null;
  return (
    <div className="flex flex-col gap-3">
      {canConfirm && holdExpiresAt && <Notice kind="info">Held until {new Date(holdExpiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Confirm to keep the car.</Notice>}
      <div className="flex flex-wrap gap-2">
        {canConfirm && (
          <Button
            pending={pending}
            onClick={() =>
              start(async () => {
                const r = await confirmReservationAction(slug, id);
                if (!r.ok) return toast(r.error, 'error');
                toast(r.data!.status === 'confirmed' ? `Confirmed${r.data!.invoice ? ` · tax invoice ${r.data!.invoice}` : ''}` : 'Sent for approval');
                router.refresh();
              })
            }
          >
            Confirm
          </Button>
        )}
        {canCancel && <Button variant="secondary" disabled={pending} onClick={() => setCancelling(true)}>Cancel booking</Button>}
      </div>
      <Modal
        open={cancelling}
        onClose={() => setCancelling(false)}
        title="Cancel this booking"
        sub="The car is released at once. An invoiced booking gets a credit note; refund any payment from the Payments panel afterwards."
        footer={
          <>
            <Button variant="secondary" onClick={() => setCancelling(false)}>Keep it</Button>
            <Button
              variant="danger"
              pending={pending}
              disabled={!reason.trim()}
              onClick={() =>
                start(async () => {
                  const r = await cancelReservationAction(slug, id, reason);
                  if (!r.ok) return toast(r.error, 'error');
                  setCancelling(false);
                  toast('Booking cancelled');
                  router.refresh();
                })
              }
            >
              Cancel booking
            </Button>
          </>
        }
      >
        <Field label="Reason" htmlFor="cx-reason"><Textarea id="cx-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </Modal>
    </div>
  );
}
