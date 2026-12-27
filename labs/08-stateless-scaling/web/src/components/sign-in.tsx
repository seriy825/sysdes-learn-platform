'use client';

import { useState } from 'react';
import { loadPhoto } from '@/lib/actions';
import { DEMO_USERS } from '@/lib/demo-users';
import type { User } from '@/lib/types';
import { useAccount } from './account';

export function SignIn() {
  const { signedIn } = useAccount();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  const signIn = async (userId: number) => {
    setSending(true);
    setError('');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      if (response.ok) {
        const user = (await response.json()) as User;
        signedIn(user, await loadPhoto());
        return;
      }
      setError(
        response.status === 404
          ? 'This user does not exist. Most likely the database is not filled yet.'
          : `Signing in failed (code ${response.status}).`,
      );
    } catch {
      setError('Cannot reach the server. Try again.');
    }
    setSending(false);
  };

  return (
    <div className="sign-in">
      <p className="muted">Demo sign-in without a password. Choose who you are:</p>
      <div className="sign-in-users">
        {DEMO_USERS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className="button"
            onClick={() => signIn(id)}
            disabled={sending}
          >
            {label}
          </button>
        ))}
      </div>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
