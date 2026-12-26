import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { CurrentUserProvider, UserSwitcher } from '@/components/current-user';
import { DEMO_USER_COOKIE, parseDemoUser } from '@/lib/demo-users';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Corner Shop', template: '%s · Corner Shop' },
  description: 'A training shop for system design practice',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const userId = parseDemoUser((await cookies()).get(DEMO_USER_COOKIE)?.value);
  return (
    <html lang="en">
      <body>
        <CurrentUserProvider initialUserId={userId}>
          <header className="header">
            <div className="header-inner">
              <Link className="brand" href="/">
                Corner Shop
              </Link>
              <nav>
                <Link href="/">Catalog</Link>
                <Link href="/orders">My orders</Link>
              </nav>
              <UserSwitcher />
            </div>
          </header>
          <main>{children}</main>
        </CurrentUserProvider>
      </body>
    </html>
  );
}
