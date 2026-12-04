/** A customer link that no longer works (QA AM-B12): customer words, not staff ones. */
export default function QuoteNotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 px-4 text-center">
      <h1 className="text-2xl font-semibold">This link is not valid any more</h1>
      <p className="max-w-sm text-fg-2">It may have been replaced by a newer one. Please use the latest email you received, or contact the rental company for a new link.</p>
    </main>
  );
}
