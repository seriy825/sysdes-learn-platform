import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AccountProvider, HeaderAccount } from '@/components/account';
import { getAccount } from '@/lib/server-api';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Corner Shop', template: '%s · Corner Shop' },
  description: 'A training shop for system design practice',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const account = await getAccount();
  return (
    <html lang="en">
      <body>
        <AccountProvider initial={account}>
          <header className="header">
            <div className="header-inner">
              <Link className="brand" href="/">
                Corner Shop
              </Link>
              <nav>
                <Link href="/">Catalog</Link>
                <Link href="/orders">My orders</Link>
              </nav>
              <HeaderAccount />
            </div>
          </header>
          <main>{children}</main>
        </AccountProvider>
      </body>
    </html>
  );
}
