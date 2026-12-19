import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque, Geist, Geist_Mono } from 'next/font/google';
import { ToastProvider } from '@rental/ui';
import { InlineScript, themeScript, ZodSetup } from '@rental/ui/document';
import './globals.css';

const ui = Geist({ subsets: ['latin'], variable: '--font-ui-src', display: 'swap' });
const display = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-display-src', weight: ['600', '700', '800'], display: 'swap' });
const mono = Geist_Mono({ subsets: ['latin'], variable: '--font-mono-src', weight: ['400', '500', '600'], display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'Rent Hatch Property', template: '%s · Rent Hatch Property' },
  description: 'Property management: portfolio, leases, rent and maintenance.',
  applicationName: 'Rent Hatch Property',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-product="property" className={`${ui.variable} ${display.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        <InlineScript html={themeScript('light')} />
      </head>
      <body className="min-h-dvh bg-canvas antialiased">
        <ZodSetup />
        <a href="#main" className="sr-only z-[200] rounded-lg bg-accent px-4 py-2 font-semibold text-on-accent focus:not-sr-only focus:fixed focus:start-4 focus:top-4">
          Skip to content
        </a>
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
