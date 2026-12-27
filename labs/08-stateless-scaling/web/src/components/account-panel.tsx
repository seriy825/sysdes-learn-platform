'use client';

import { type ChangeEvent, useState } from 'react';
import { toSquareJpeg } from '@/lib/square-jpeg';
import type { User } from '@/lib/types';
import { useAccount } from './account';
import { Avatar } from './avatar';
import { SignIn } from './sign-in';

export function AccountPanel() {
  const { account } = useAccount();
  if (account.kind === 'signed-out') return <SignIn />;
  if (account.kind === 'unavailable') {
    return (
      <p className="notice notice-error">Your account could not be loaded. Reload the page.</p>
    );
  }
  return <Profile key={account.user.id} user={account.user} photo={account.photo} />;
}

type State =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'done'; message: string }
  | { kind: 'signed-out'; version: number }
  | { kind: 'failed'; message: string };

function Profile({ user, photo }: { user: User; photo: string | null }) {
  const { photoChanged, version } = useAccount();
  const [state, setState] = useState<State>({ kind: 'idle' });
  const sending = state.kind === 'sending';

  const send = async (image: Blob | null) => {
    const response = await fetch('/api/users/me/avatar', {
      method: image ? 'PUT' : 'DELETE',
      ...(image && { headers: { 'Content-Type': 'image/jpeg' }, body: image }),
    }).catch(() => null);

    if (!response) {
      setState({ kind: 'failed', message: 'Cannot reach the server. Try again.' });
    } else if (response.status === 401) {
      setState({ kind: 'signed-out', version });
    } else if (response.ok) {
      setState({ kind: 'done', message: image ? 'Photo saved.' : 'Photo removed.' });
      photoChanged(image && URL.createObjectURL(image));
    } else {
      const action = image ? 'saved' : 'removed';
      setState({
        kind: 'failed',
        message: `The photo could not be ${action} (code ${response.status}).`,
      });
    }
  };

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    setState({ kind: 'sending' });
    const image = await toSquareJpeg(file).catch(() => null);
    // Without this, choosing the same file again would not fire the event.
    input.value = '';
    if (image) await send(image);
    else setState({ kind: 'failed', message: 'This file is not a picture the browser can open.' });
  };

  const remove = async () => {
    setState({ kind: 'sending' });
    await send(null);
  };

  return (
    <>
      <section className="account">
        <Avatar name={user.name} photo={photo} large />
        <div>
          <h2>{user.name}</h2>
          <p className="muted">{user.email}</p>
          <div className="photo-actions">
            <label className="button">
              {photo ? 'Replace photo' : 'Upload photo'}
              <input
                className="visually-hidden"
                type="file"
                accept="image/*"
                disabled={sending}
                onChange={upload}
              />
            </label>
            {photo && (
              <button className="link-button" onClick={remove} disabled={sending}>
                Remove photo
              </button>
            )}
          </div>
        </div>
      </section>
      <div aria-live="polite">
        {sending && <p className="notice">Sending…</p>}
        {state.kind === 'done' && <p className="notice notice-ok">{state.message}</p>}
        {state.kind === 'failed' && <p className="notice notice-error">{state.message}</p>}
        {state.kind === 'signed-out' && state.version === version && (
          <>
            <p className="notice">Sign in to change your photo.</p>
            <SignIn />
          </>
        )}
      </div>
    </>
  );
}
