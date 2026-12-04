'use client';

import { PageError } from '@/components/page-error';

export default function WorkspaceError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <PageError {...props} />;
}
