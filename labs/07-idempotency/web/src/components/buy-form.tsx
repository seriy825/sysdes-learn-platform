'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useRef, useState } from 'react';
import type { Order } from '@/lib/types';
import { useCurrentUser } from './current-user';

type State =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'done'; orderId: number }
  | { kind: 'failed'; message: string }
  | { kind: 'unknown' };

export function BuyForm(props: { productId: number; stock: number }) {
  const { userId } = useCurrentUser();
  // Another user starts a new purchase.
  return <PurchaseForm key={userId} userId={userId} {...props} />;
}

function PurchaseForm({
  userId,
  productId,
  stock,
}: {
  userId: number;
  productId: number;
  stock: number;
}) {
  const router = useRouter();
  const [quantity, setQuantity] = useState('1');
  const [state, setState] = useState<State>({ kind: 'idle' });
  // One key per purchase. It stays while the outcome is unknown, so a retry is the same purchase.
  const purchaseKey = useRef<string | null>(null);

  if (stock === 0 && state.kind !== 'done') {
    return <p className="notice">Out of stock.</p>;
  }

  const changeQuantity = (value: string) => {
    setQuantity(value);
    setState({ kind: 'idle' });
    purchaseKey.current = null;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState({ kind: 'sending' });
    purchaseKey.current ??= randomKey();
    try {
      const response = await fetch('/api/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-User-Id': String(userId),
          'Idempotency-Key': purchaseKey.current,
        },
        body: JSON.stringify({ items: [{ productId, quantity: Number(quantity) }] }),
      });
      if (await isOutcomeUnknown(response)) {
        // No refresh here: if the page cannot be loaded either, the form and its key would be gone.
        setState({ kind: 'unknown' });
        return;
      }
      if (!response.ok) {
        setState({ kind: 'failed', message: await failureMessage(response) });
      } else {
        const order = (await response.json()) as Order;
        setState({ kind: 'done', orderId: order.id });
      }
      purchaseKey.current = null;
      router.refresh();
    } catch {
      setState({ kind: 'unknown' });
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
            disabled={state.kind === 'sending'}
            value={quantity}
            onChange={(event) => changeQuantity(event.target.value)}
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
        {state.kind === 'failed' && <p className="notice notice-error">{state.message}</p>}
        {state.kind === 'unknown' && (
          <p className="notice notice-error">
            No clear answer from the server, so we do not know whether your order was placed. Press
            Buy to try again.
          </p>
        )}
      </div>
    </form>
  );
}

/** crypto.randomUUID exists only on https and localhost, getRandomValues works everywhere. */
function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function isOutcomeUnknown(response: Response): Promise<boolean> {
  if (response.status === 409) {
    const { code } = (await response.clone().json()) as { code?: string };
    return code !== 'OUT_OF_STOCK';
  }
  return response.status >= 500;
}

async function failureMessage(response: Response): Promise<string> {
  if (response.status === 409) {
    const body = (await response.json().catch(() => null)) as {
      items?: { available: number }[];
    } | null;
    return `Not enough in stock. Available now: ${body?.items?.[0]?.available ?? 0}.`;
  }
  if (response.status === 404) {
    return 'User or product not found. The database may not be filled yet.';
  }
  return `The order could not be placed (code ${response.status}).`;
}
