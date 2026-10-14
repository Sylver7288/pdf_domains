import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { get, post, setUnauthorizedHandler } from '../lib/api.js';
import { useQueryClient } from '@tanstack/react-query';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const currentUserId = useRef(null);
  const [state, setState] = useState({ loading: true, user: null, usage: null, limits: null });
  const sessionExpired = useRef(false);

  const apply = useCallback((data) => {
    const nextUserId = data?.user?.id ?? null;
    if (currentUserId.current !== nextUserId) {
      queryClient.clear();
      currentUserId.current = nextUserId;
    }
    setState({ loading: false, user: data?.user ?? null, usage: data?.usage ?? null, limits: data?.limits ?? null });
  }, [queryClient]);

  const refresh = useCallback(async () => {
    try {
      apply(await get('/auth/session'));
    } catch {
      apply(null);
    }
  }, [apply]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // If the server says the session is gone (expired, revoked, suspended), drop the local user.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      sessionExpired.current = true;
      apply(null);
    });
    return () => setUnauthorizedHandler(null);
  }, [apply]);

  const login = useCallback(async (email, password) => {
    const data = await post('/auth/login', { email, password });
    sessionExpired.current = false;
    apply(data);
    return data.user;
  }, [apply]);

  const register = useCallback(async (name, email, password) => {
    const data = await post('/auth/register', { name, email, password });
    sessionExpired.current = false;
    apply(data);
    return data.user;
  }, [apply]);

  const logout = useCallback(async () => {
    try {
      await post('/auth/logout');
    } finally {
      apply(null);
    }
  }, [apply]);

  const setUsage = useCallback((usage) => {
    if (usage) setState((s) => ({ ...s, usage }));
  }, []);

  const value = useMemo(
    () => ({ ...state, login, register, logout, refresh, setUsage, applySession: apply, sessionExpired }),
    [state, login, register, logout, refresh, setUsage, apply],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
