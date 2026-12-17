import { PrivacyDocument, PRIVACY_TITLE } from '@rental/ui/legal';

export const metadata = { title: PRIVACY_TITLE };

export default function PrivacyPage() {
  return <PrivacyDocument product="events" intro={<p>How Rent Hatch handles information, including data from a connected QuickBooks Online company.</p>} />;
}
