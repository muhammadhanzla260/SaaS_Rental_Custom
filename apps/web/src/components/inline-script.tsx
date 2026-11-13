import { headers } from 'next/headers';

/**
 * An inline script that runs under the strict Content-Security-Policy: it carries this request's nonce
 * (set by proxy.ts). Server component only; reading headers makes the page render per request.
 */
export async function InlineScript({ html }: { html: string }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return <script nonce={nonce} dangerouslySetInnerHTML={{ __html: html }} />;
}
