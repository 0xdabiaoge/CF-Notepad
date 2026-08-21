import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, jsonBody, setCsrfToken } from '../api';
import { clearPrivateStorage } from '../offline';

interface User { id: string; username: string; csrfToken: string }
interface StatusResponse { initialized: boolean; authenticated: boolean; user: User | null }

interface AuthContextValue {
  loading: boolean;
  initialized: boolean;
  user: User | null;
  refresh: () => Promise<void>;
  acceptUser: (user: User) => void;
  logout: (forgetDevice?: boolean) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [initialized, setInitialized] = useState(false);
  const [user, setUser] = useState<User | null>(null);

  const acceptUser = useCallback((next: User) => {
    setCsrfToken(next.csrfToken);
    setUser(next);
    setInitialized(true);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const status = await api<StatusResponse>('/api/auth/status');
      setInitialized(status.initialized);
      setUser(status.user);
      setCsrfToken(status.user?.csrfToken ?? '');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const logout = useCallback(async (forgetDevice = false) => {
    await api('/api/auth/secure/logout', { method: 'POST', ...jsonBody({ forgetDevice }) });
    await clearPrivateStorage();
    setCsrfToken('');
    setUser(null);
  }, []);

  const value = useMemo(() => ({ loading, initialized, user, refresh, acceptUser, logout }), [loading, initialized, user, refresh, acceptUser, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}

