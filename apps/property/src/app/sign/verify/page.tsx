import { Card, PageTitle } from '@rental/ui';
import { VerifyForm } from './verify-form';

export const metadata = { title: 'Check a signed copy' };

/** Anyone holding a signed copy can check it is exactly what was signed. */
export default function VerifyPage() {
  return (
    <main id="main" className="mx-auto flex w-full max-w-[640px] flex-col gap-4 px-4 py-8">
      <PageTitle title="Check a signed copy" sub="Documents signed through Rent Hatch carry a fingerprint. Choose the PDF to check that it is exactly the copy that was signed. The file is checked and not kept, and nothing of what it says is shown." />
      <Card className="p-5"><VerifyForm /></Card>
    </main>
  );
}
