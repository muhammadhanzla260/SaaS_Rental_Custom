import { PrivacyDocument, PRIVACY_TITLE } from '@rental/ui/legal';

export const metadata = { title: PRIVACY_TITLE };

export default function PrivacyPage() {
  return <PrivacyDocument product="property" intro={<p>How Rent Hatch Property handles information about owners, tenants and properties.</p>} />;
}
