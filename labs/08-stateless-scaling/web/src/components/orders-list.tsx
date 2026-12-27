'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { formatDate, formatDuration, formatMoney } from '@/lib/format';
import type { Order, OrderStatus } from '@/lib/types';
import { useAccount } from './account';
import { SignIn } from './sign-in';

const STATUS_LABELS: Record<OrderStatus, string> = {
  new: 'New',
  paid: 'Paid',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

const FILTERS: { value: OrderStatus | ''; label: string }[] = [
  { value: '', label: 'All' },
  ...(Object.entries(STATUS_LABELS) as [OrderStatus, string][]).map(([value, label]) => ({
    value,
    label,
  })),
];

export function OrdersList() {
  const { version } = useAccount();
  const [status, setStatus] = useState<OrderStatus | ''>('');
  const [attempt, setAttempt] = useState(0);

  return (
    <>
      <fieldset className="filters">
        <legend className="visually-hidden">Order status</legend>
        {FILTERS.map(({ value, label }) => (
          <label key={value}>
            <input
              type="radio"
              name="status"
              checked={status === value}
              onChange={() => setStatus(value)}
            />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <OrdersResult
        key={`${version}:${status}:${attempt}`}
        status={status}
        onReload={() => setAttempt(attempt + 1)}
      />
    </>
  );
}

type State =
  | { kind: 'loading' }
  | { kind: 'signed-out'; elapsed: number }
  | { kind: 'failed'; message: string; elapsed: number }
  | { kind: 'loaded'; orders: Order[]; elapsed: number };

function OrdersResult({ status, onReload }: { status: OrderStatus | ''; onReload: () => void }) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const startedAt = performance.now();
      const elapsed = () => performance.now() - startedAt;
      try {
        const query = new URLSearchParams({ limit: '20', ...(status && { status }) });
        const response = await fetch(`/api/users/orders?${query}`, {
          signal: controller.signal,
        });
        if (response.status === 401) {
          setState({ kind: 'signed-out', elapsed: elapsed() });
          return;
        }
        if (!response.ok) {
          const message = `The server returned an error (code ${response.status}).`;
          setState({ kind: 'failed', message, elapsed: elapsed() });
          return;
        }
        const { items } = (await response.json()) as { items: Order[] };
        setState({ kind: 'loaded', orders: items, elapsed: elapsed() });
      } catch {
        if (!controller.signal.aborted) {
          setState({ kind: 'failed', message: 'Cannot reach the server.', elapsed: elapsed() });
        }
      }
    };
    void load();
    return () => controller.abort();
  }, [status]);

  return (
    <section aria-busy={state.kind === 'loading'}>
      <div className="timing" aria-live="polite">
        <span>
          API response:{' '}
          <strong>{state.kind === 'loading' ? 'waiting…' : formatDuration(state.elapsed)}</strong>
        </span>
        <button className="link-button" onClick={onReload} disabled={state.kind === 'loading'}>
          Reload
        </button>
      </div>
      {state.kind === 'loading' && <OrdersSkeleton />}
      {state.kind === 'signed-out' && (
        <div className="empty">
          <h2>Sign in to see your orders</h2>
          <SignIn />
        </div>
      )}
      {state.kind === 'failed' && (
        <div className="empty">
          <h2>The orders could not be loaded</h2>
          <p>{state.message}</p>
        </div>
      )}
      {state.kind === 'loaded' && state.orders.length === 0 && (
        <div className="empty">
          <h2>No orders</h2>
          <p>{status ? 'Try another status.' : 'Choose something in the catalog.'}</p>
          <Link className="button" href="/">
            Go to the catalog
          </Link>
        </div>
      )}
      {state.kind === 'loaded' && state.orders.length > 0 && (
        <ul className="orders">
          {state.orders.map((order) => (
            <OrderCard key={order.id} order={order} />
          ))}
        </ul>
      )}
    </section>
  );
}

function OrderCard({ order }: { order: Order }) {
  return (
    <li className="order">
      <div className="order-head">
        <div>
          <h2>Order #{order.id}</h2>
          <time dateTime={order.createdAt}>{formatDate(order.createdAt)}</time>
        </div>
        <span className="status" data-status={order.status}>
          {STATUS_LABELS[order.status]}
        </span>
      </div>
      <ul className="order-items">
        {order.items.map((item) => (
          <li key={item.productId}>
            <Link href={`/products/${item.productId}`}>{item.productName}</Link>
            <span>
              {item.quantity} × {formatMoney(item.unitPriceCents)}
            </span>
          </li>
        ))}
      </ul>
      <p className="order-total">
        Total <strong>{formatMoney(order.totalCents)}</strong>
      </p>
    </li>
  );
}

function OrdersSkeleton() {
  return (
    <div className="orders" role="status" aria-label="Loading orders">
      {[1, 2, 3].map((key) => (
        <div key={key} className="skeleton skeleton-order" />
      ))}
    </div>
  );
}
