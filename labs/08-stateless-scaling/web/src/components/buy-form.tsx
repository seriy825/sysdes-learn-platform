'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import type { Order } from '@/lib/types';
import { useAccount } from './account';
import { SignIn } from './sign-in';

type State =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'signed-out'; version: number }
  | { kind: 'done'; orderId: number }
  | { kind: 'failed'; message: string };

export function BuyForm({ productId, stock }: { productId: number; stock: number }) {
  const { version } = useAccount();
  const router = useRouter();
  const [quantity, setQuantity] = useState('1');
  const [state, setState] = useState<State>({ kind: 'idle' });

  if (stock === 0 && state.kind !== 'done') {
    return <p className="notice">Out of stock.</p>;
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState({ kind: 'sending' });
    try {
      const response = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{ productId, quantity: Number(quantity) }] }),
      });
      if (response.status === 401) {
        setState({ kind: 'signed-out', version });
        return;
      }
      if (!response.ok) {
        setState({ kind: 'failed', message: await failureMessage(response) });
      } else {
        const order = (await response.json()) as Order;
        setState({ kind: 'done', orderId: order.id });
      }
      router.refresh();
    } catch {
      setState({ kind: 'failed', message: 'Cannot reach the server. Try again.' });
    }
  };

  return (
    <form className="buy" onSubmit={submit}>
      <div className="buy-row">
        <label>
          <span>Quantity</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={Math.min(100, stock)}
            required
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
          />
        </label>
        <button className="button" disabled={state.kind === 'sending'}>
          {state.kind === 'sending' ? 'Placing order…' : 'Buy'}
        </button>
      </div>
      <div aria-live="polite">
        {state.kind === 'done' && (
          <p className="notice notice-ok">
            Order #{state.orderId} placed. <Link href="/orders">Open my orders</Link>
          </p>
        )}
        {state.kind === 'signed-out' && state.version === version && (
          <>
            <p className="notice">Sign in to buy.</p>
            <SignIn />
          </>
        )}
        {state.kind === 'failed' && <p className="notice notice-error">{state.message}</p>}
      </div>
    </form>
  );
}

async function failureMessage(response: Response): Promise<string> {
  if (response.status === 409) {
    const body = (await response.json().catch(() => null)) as {
      items?: { available: number }[];
    } | null;
    return `Not enough in stock. Available now: ${body?.items?.[0]?.available ?? 0}.`;
  }
  if (response.status === 404) {
    return 'Product not found. The database may not be filled yet.';
  }
  return `The order could not be placed (code ${response.status}).`;
}
