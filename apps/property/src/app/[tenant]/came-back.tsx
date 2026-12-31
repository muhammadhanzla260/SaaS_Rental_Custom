import { MONEY_OUT_REASONS } from '@rental/property/server';
import { moneyOutReturnAction } from '@/server/actions/property';
import { Panel } from './panel';
import { Choose, Text } from './ui';

/** "It came back": a payment we sent (or approved) that did not arrive. The books are corrected and it can be paid again. */
export function CameBack({ slug, kind, id, to, amount }: { slug: string; kind: 'payout' | 'vendor' | 'deposit'; id: string; to: string; amount: string }) {
  return (
    <Panel label="It came back" title={`${amount} to ${to} came back`} sub="Use this when the bank or the post returned it, or it was never sent. The money goes back in the books, then it can be paid again with two people, like the first time."
      action={moneyOutReturnAction.bind(null, slug)} submit="Record it" hidden={{ kind, id }} variant="secondary" plus={false} testId="came-back">
      <Choose label="What happened" name="reason" id={`why-${id}`} defaultValue=""><option value="" disabled>Choose one</option>{Object.entries(MONEY_OUT_REASONS).filter(([k]) => kind !== 'deposit' || (k !== 'bad_account' && k !== 'not_sent')).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Choose>
      <Text label="Details, for the record" name="note" id={`note-${id}`} />
    </Panel>
  );
}
