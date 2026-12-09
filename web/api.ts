export interface Me {
  id: string;
  username: string;
  isAdmin: boolean;
  points: number;
}

export const getToken = () => localStorage.getItem('moker_token');
export const setToken = (t: string | null) => (t ? localStorage.setItem('moker_token', t) : localStorage.removeItem('moker_token'));

export async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const res = await fetch('/api' + path, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(getToken() ? { authorization: 'Bearer ' + getToken() } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/login') window.dispatchEvent(new Event('moker:logout'));
    throw new Error(data.error ?? '요청 실패');
  }
  return data as T;
}

export const fmt = (n: number) => n.toLocaleString('en-US');
export const fmtShort = (n: number) =>
  n >= 1_000_000 ? (n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0) + 'M' : n >= 10_000 ? (n / 1000).toFixed(n % 1000 ? 1 : 0) + 'K' : fmt(n);
export const timeAgo = (t: number) => {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
