import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { KimmiProvider } from '@dimmi/kimmi-react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Paperplane',
  description: 'Invoices that get paid on time.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {/* A client component, used from this server component as is. Route changes through next/link are recorded as navigations. */}
        <KimmiProvider
          options={{
            key: process.env.NEXT_PUBLIC_KIMMI_KEY ?? '',
            host: process.env.NEXT_PUBLIC_KIMMI_HOST ?? 'http://localhost:8700',
            release: 'marketing@2.0.0',
          }}
        />
        <header className="header">
          <Link href="/" className="brand">
            Paperplane
          </Link>
          <nav className="nav">
            <Link href="/pricing" data-testid="nav-pricing">
              Pricing
            </Link>
            <Link href="/signup" className="button primary" data-testid="nav-signup">
              Start free
            </Link>
          </nav>
        </header>
        <main className="main">{children}</main>
      </body>
    </html>
  );
}
