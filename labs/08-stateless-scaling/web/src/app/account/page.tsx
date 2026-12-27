import type { Metadata } from 'next';
import { AccountPanel } from '@/components/account-panel';

export const metadata: Metadata = { title: 'My account' };

export default function AccountPage() {
  return (
    <>
      <h1>My account</h1>
      <AccountPanel />
    </>
  );
}
