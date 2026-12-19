import { TermsDocument, TERMS_TITLE } from '@rental/ui/legal';

export const metadata = { title: TERMS_TITLE };

export default function TermsPage() {
  return <TermsDocument intro={<p>The rules for using Rent Hatch Property, the property management software at property.renthatch.org.</p>} />;
}
