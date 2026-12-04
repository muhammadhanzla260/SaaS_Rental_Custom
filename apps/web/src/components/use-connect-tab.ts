'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useToast } from '@/components/kit';

type Result = { kind: 'success' | 'warning' | 'danger'; text: string };
type Msg = { type: 'result'; kind: Result['kind']; text: string } | { type: 'ack' };

/**
 * "Connect with <provider>" (QuickBooks, Stripe) in a new tab, so the app stays open where it was.
 *
 * The tab is opened inside the click, before waiting for the server (a tab opened later is blocked as a pop-up), then
 * sent to the provider. The provider sends the person back to the settings page in that tab with ?<param>=<result>;
 * that page tells the original tab (BroadcastChannel), the original refreshes and shows the result, and the extra tab
 * closes once the original has heard (if the original is gone, it stays open showing the result). If the browser
 * blocks the new tab, it falls back to the same tab, as before.
 *
 *   const open = useConnectTab({ channel: `qbo:${slug}`, param: 'qbo', result, start });
 *   <Button onClick={() => open(() => startQuickbooksAction(slug), done)}>Connect QuickBooks</Button>
 */
export function useConnectTab({ channel, param, result, start, label }: {
  channel: string; param: string; result: Result | null; start: (fn: () => Promise<void>) => void; label: string;
}) {
  const router = useRouter();
  const toast = useToast();

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(`rh-connect:${channel}`);
    const fromReturn = !!result && new URLSearchParams(window.location.search).has(param);
    ch.onmessage = (ev: MessageEvent<Msg>) => {
      const m = ev.data;
      if (m?.type === 'result' && !fromReturn) {
        ch.postMessage({ type: 'ack' } satisfies Msg);
        toast(m.text, m.kind === 'success' ? 'ok' : 'error');
        router.refresh();
      } else if (m?.type === 'ack' && fromReturn) {
        window.close();
      }
    };
    if (fromReturn && result) ch.postMessage({ type: 'result', kind: result.kind, text: result.text } satisfies Msg);
    return () => ch.close();
  }, [channel, param, result]); // eslint-disable-line react-hooks/exhaustive-deps

  return (getUrl: () => Promise<{ ok: boolean; data?: { url: string }; error?: string; message?: string }>, onFail: (r: { ok: boolean; error?: string; message?: string }) => void) => {
    const tab = window.open('', '_blank');
    start(async () => {
      const r = await getUrl();
      if (!r.ok || !r.data) {
        tab?.close();
        onFail(r);
        return;
      }
      if (tab && !tab.closed) {
        tab.opener = null;
        tab.location.href = r.data.url;
        toast(`${label} opened in a new tab. Finish there; this page updates by itself.`, 'info');
      } else {
        window.location.assign(r.data.url);
      }
    });
  };
}
