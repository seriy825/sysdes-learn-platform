'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, type ReactNode, useContext, useState } from 'react';
import type { Account, User } from '@/lib/types';
import { Avatar } from './avatar';

const AccountContext = createContext<{
  account: Account;
  /** Changes on every sign-in and sign-out. */
  version: number;
  signedIn: (user: User, photo: string | null) => void;
  signedOut: () => void;
  photoChanged: (photo: string | null) => void;
} | null>(null);

export function AccountProvider({ initial, children }: { initial: Account; children: ReactNode }) {
  const [state, setState] = useState({ account: initial, version: 0 });
  const change = (account: Account) =>
    setState(({ version }) => ({ account, version: version + 1 }));
  const photoChanged = (photo: string | null) =>
    setState(({ account, version }) => ({
      account: account.kind === 'signed-in' ? { ...account, photo } : account,
      version,
    }));
  return (
    <AccountContext
      value={{
        ...state,
        signedIn: (user, photo) => change({ kind: 'signed-in', user, photo }),
        signedOut: () => change({ kind: 'signed-out' }),
        photoChanged,
      }}
    >
      {children}
    </AccountContext>
  );
}

export function useAccount() {
  const value = useContext(AccountContext);
  if (!value) throw new Error('useAccount needs AccountProvider');
  return value;
}

export function HeaderAccount() {
  const { account } = useAccount();
  const pathname = usePathname();
  return (
    <div className="header-account">
      {account.kind === 'signed-in' ? (
        <>
          <Link href="/account">
            <Avatar name={account.user.name} photo={account.photo} />
            <span className="header-name">{account.user.name}</span>
          </Link>
          {/* The key drops an old error message when another page opens. */}
          <SignOutButton key={pathname} />
        </>
      ) : (
        <Link href="/account">{account.kind === 'signed-out' ? 'Sign in' : 'Account'}</Link>
      )}
    </div>
  );
}

function SignOutButton() {
  const { signedOut } = useAccount();
  const [state, setState] = useState<'idle' | 'sending' | 'failed'>('idle');

  const signOut = async () => {
    setState('sending');
    const response = await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
    if (response?.ok) signedOut();
    else setState('failed');
  };

  return (
    <>
      <button className="link-button" onClick={signOut} disabled={state === 'sending'}>
        Sign out
      </button>
      {state === 'failed' && (
        <span className="header-error" role="alert">
          Not signed out. Try again.
        </span>
      )}
    </>
  );
}
