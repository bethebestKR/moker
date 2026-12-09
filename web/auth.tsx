import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, getToken, setToken, type Me } from './api';

interface AuthCtx {
  me: Me | null;
  loading: boolean;
  setMe: (m: Me | null) => void;
  refresh: () => Promise<void>;
  setPoints: (p: number) => void;
  logout: () => void;
}
const Ctx = createContext<AuthCtx>(null!);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    if (!getToken()) {
      setMe(null);
      setLoading(false);
      return;
    }
    try {
      const { user } = await api<{ user: Me }>('/me');
      setMe(user);
    } catch {
      setMe(null);
    }
    setLoading(false);
  }, []);
  const logout = useCallback(() => {
    api('/logout', {}).catch(() => {});
    setToken(null);
    setMe(null);
  }, []);
  useEffect(() => {
    refresh();
    const onOut = () => {
      setToken(null);
      setMe(null);
    };
    window.addEventListener('moker:logout', onOut);
    return () => window.removeEventListener('moker:logout', onOut);
  }, [refresh]);
  const setPoints = useCallback((p: number) => setMe((m) => (m ? { ...m, points: p } : m)), []);
  return <Ctx.Provider value={{ me, loading, setMe, refresh, setPoints, logout }}>{children}</Ctx.Provider>;
}
