/** Not-found for links people open without an account (application, signing, job, listings): no staff wording (QA AM-11). */
export function PublicNotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 px-4 text-center">
      <h1 className="text-2xl font-semibold">This link does not work</h1>
      <p className="max-w-sm text-muted">It may have expired or been replaced by a newer one. Ask the business that sent it for a new link.</p>
    </main>
  );
}
