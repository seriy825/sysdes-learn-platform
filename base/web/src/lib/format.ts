const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'USD' });
const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: 'UTC' });

export const formatMoney = (cents: number): string => money.format(cents / 100);
export const formatDate = (iso: string): string => date.format(new Date(iso));
export const formatDuration = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)} мс` : `${(ms / 1000).toFixed(2).replace('.', ',')} с`;
