'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { formatDate, formatDuration, formatMoney } from '@/lib/format';
import type { Order, OrderStatus } from '@/lib/types';
import { useCurrentUser } from './current-user';

const STATUS_LABELS: Record<OrderStatus, string> = {
  new: 'Новый',
  paid: 'Оплачен',
  shipped: 'В пути',
  delivered: 'Доставлен',
  cancelled: 'Отменён',
};

const FILTERS: { value: OrderStatus | ''; label: string }[] = [
  { value: '', label: 'Все' },
  ...(Object.entries(STATUS_LABELS) as [OrderStatus, string][]).map(([value, label]) => ({
    value,
    label,
  })),
];

export function OrdersList() {
  const { userId } = useCurrentUser();
  const [status, setStatus] = useState<OrderStatus | ''>('');
  const [attempt, setAttempt] = useState(0);

  return (
    <>
      <fieldset className="filters">
        <legend className="visually-hidden">Статус заказа</legend>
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
        key={`${userId}:${status}:${attempt}`}
        userId={userId}
        status={status}
        onReload={() => setAttempt(attempt + 1)}
      />
    </>
  );
}

type State =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string; elapsed: number }
  | { kind: 'loaded'; orders: Order[]; elapsed: number };

function OrdersResult({
  userId,
  status,
  onReload,
}: {
  userId: number;
  status: OrderStatus | '';
  onReload: () => void;
}) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const startedAt = performance.now();
      const elapsed = () => performance.now() - startedAt;
      try {
        const query = new URLSearchParams({ limit: '20', ...(status && { status }) });
        const response = await fetch(`/api/users/orders?${query}`, {
          headers: { 'X-User-Id': String(userId) },
          signal: controller.signal,
        });
        if (!response.ok) {
          const message =
            response.status === 404
              ? 'Такого пользователя нет в базе. Скорее всего, она ещё не заполнена.'
              : `Сервер ответил ошибкой (код ${response.status}).`;
          setState({ kind: 'failed', message, elapsed: elapsed() });
          return;
        }
        const { items } = (await response.json()) as { items: Order[] };
        setState({ kind: 'loaded', orders: items, elapsed: elapsed() });
      } catch {
        if (!controller.signal.aborted) {
          setState({ kind: 'failed', message: 'Нет связи с сервером.', elapsed: elapsed() });
        }
      }
    };
    void load();
    return () => controller.abort();
  }, [userId, status]);

  return (
    <section aria-busy={state.kind === 'loading'}>
      <div className="timing" aria-live="polite">
        <span>
          Ответ API:{' '}
          <strong>{state.kind === 'loading' ? 'ждём…' : formatDuration(state.elapsed)}</strong>
        </span>
        <button className="link-button" onClick={onReload} disabled={state.kind === 'loading'}>
          Обновить
        </button>
      </div>
      {state.kind === 'loading' && <OrdersSkeleton />}
      {state.kind === 'failed' && (
        <div className="empty">
          <h2>Заказы не загрузились</h2>
          <p>{state.message}</p>
        </div>
      )}
      {state.kind === 'loaded' && state.orders.length === 0 && (
        <div className="empty">
          <h2>Заказов нет</h2>
          <p>{status ? 'Попробуйте другой статус.' : 'Выберите что-нибудь в каталоге.'}</p>
          <Link className="button" href="/">
            Перейти в каталог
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
          <h2>Заказ №{order.id}</h2>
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
        Итого <strong>{formatMoney(order.totalCents)}</strong>
      </p>
    </li>
  );
}

function OrdersSkeleton() {
  return (
    <div className="orders" role="status" aria-label="Загружаем заказы">
      {[1, 2, 3].map((key) => (
        <div key={key} className="skeleton skeleton-order" />
      ))}
    </div>
  );
}
