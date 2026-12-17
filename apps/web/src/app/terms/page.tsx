import { TermsDocument, TERMS_TITLE } from '@rental/ui/legal';

export const metadata = { title: TERMS_TITLE };

export default function TermsPage() {
  return <TermsDocument product="events" intro={<p>The rules for using Rent Hatch, the rental management software at app.renthatch.org.</p>} />;
}
