'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import type { Order } from '@/lib/types';
import { useCurrentUser } from './current-user';

type State =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'done'; orderId: number }
  | { kind: 'failed'; message: string };

export function BuyForm({ productId, stock }: { productId: number; stock: number }) {
  const { userId } = useCurrentUser();
  const router = useRouter();
  const [quantity, setQuantity] = useState('1');
  const [state, setState] = useState<State>({ kind: 'idle' });

  if (stock === 0 && state.kind !== 'done') {
    return <p className="notice">Товар закончился.</p>;
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState({ kind: 'sending' });
    try {
      const response = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-User-Id': String(userId) },
        body: JSON.stringify({ items: [{ productId, quantity: Number(quantity) }] }),
      });
      if (!response.ok) {
        setState({ kind: 'failed', message: await failureMessage(response) });
      } else {
        const order = (await response.json()) as Order;
        setState({ kind: 'done', orderId: order.id });
      }
      router.refresh();
    } catch {
      setState({ kind: 'failed', message: 'Нет связи с сервером. Попробуйте ещё раз.' });
    }
  };

  return (
    <form className="buy" onSubmit={submit}>
      <div className="buy-row">
        <label>
          <span>Количество</span>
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
          {state.kind === 'sending' ? 'Оформляем…' : 'Купить'}
        </button>
      </div>
      <div aria-live="polite">
        {state.kind === 'done' && (
          <p className="notice notice-ok">
            Заказ №{state.orderId} оформлен. <Link href="/orders">Открыть мои заказы</Link>
          </p>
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
    return `Столько нет на складе. Сейчас доступно: ${body?.items?.[0]?.available ?? 0} шт.`;
  }
  if (response.status === 404) {
    return 'Пользователь или товар не найден. Возможно, база ещё не заполнена.';
  }
  return `Не удалось оформить заказ (код ${response.status}).`;
}
