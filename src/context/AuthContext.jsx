import React, { createContext, useContext, useState, useEffect } from 'react';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { LogoutModal } from '../components/Auth/LogoutModal';

const AuthContext = createContext(null);

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000; // 5 hours in milliseconds

const isNetworkFetchError = (errOrMsg) => {
  const msg = String(errOrMsg?.message || errOrMsg || '').toLowerCase();
  return (
    msg.includes('networkerror') ||
    msg.includes('failed to fetch') ||
    msg.includes('load failed') ||
    msg.includes('network request failed') ||
    msg.includes('fetch')
  );
};

const formatAuthErrorMessage = (errOrMsg) => {
  const raw = errOrMsg?.message || String(errOrMsg || 'Authentication failed.');
  if (isNetworkFetchError(raw)) {
    return 'Network error: Unable to reach the cloud server (supabase.co). Your ISP/DNS, VPN, or browser privacy blocker may be blocking the connection. Try switching DNS (1.1.1.1 / 8.8.8.8), disabling ad/tracking blockers for this site, or switching networks.';
  }
  return raw;
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(() => {
    try {
      const sessionStart = parseInt(localStorage.getItem('pipdesk_session_start') || '0', 10);
      if (sessionStart && Date.now() - sessionStart >= FIVE_HOURS_MS) {
        return null;
      }
      const savedUser = localStorage.getItem('pipdesk_user_obj');
      return savedUser ? JSON.parse(savedUser) : null;
    } catch {
      return null;
    }
  });
  const [token, setToken] = useState(() => localStorage.getItem('pipdesk_auth_token') || null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authError, setAuthError] = useState('');
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutReason, setLogoutReason] = useState('');

  // Validate session and 5-hour limit on mount
  useEffect(() => {
    const initAuth = async () => {
      // Check 5-hour session expiry
      const sessionStart = parseInt(localStorage.getItem('pipdesk_session_start') || '0', 10);
      if (sessionStart && Date.now() - sessionStart >= FIVE_HOURS_MS) {
        logout('Your 5-hour session has expired for security. Please sign in again.');
        setIsLoading(false);
        return;
      }

      if (isSupabaseConfigured) {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (session && session.user) {
            setUser({
              id: session.user.id,
              email: session.user.email,
              name: session.user.user_metadata?.name || session.user.email.split('@')[0],
            });
            setToken(session.access_token);
          } else {
            // Check fallback token or prompt login
            const savedUser = localStorage.getItem('pipdesk_user_obj');
            if (token && savedUser) {
              try { setUser(JSON.parse(savedUser)); } catch { /* ignore */ }
            }
          }
        } catch (err) {
          console.warn('Supabase session check error:', err);
        } finally {
          setIsLoading(false);
        }
      } else if (token) {
        try {
          const res = await fetch('/api/auth/me', {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (res.ok) {
            const data = await res.json();
            setUser(data.user);
          } else {
            logout('Session invalid or expired. Please sign in again.');
          }
        } catch (err) {
          console.warn('Backend offline, using cached session:', err);
          const savedUser = localStorage.getItem('pipdesk_user_obj');
          if (savedUser) setUser(JSON.parse(savedUser));
        } finally {
          setIsLoading(false);
        }
      } else {
        setIsLoading(false);
      }
    };

    initAuth();

    // Listen to Supabase auth state changes
    if (isSupabaseConfigured) {
      const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
        if (session?.user) {
          const userObj = {
            id: session.user.id,
            email: session.user.email,
            name: session.user.user_metadata?.name || session.user.email.split('@')[0],
          };
          setUser(userObj);
          setToken(session.access_token);
          localStorage.setItem('pipdesk_user_obj', JSON.stringify(userObj));
          localStorage.setItem('pipdesk_auth_token', session.access_token);
        }
      });

      return () => subscription.unsubscribe();
    }
  }, []);

  // Periodic check: automatically log out after 5 hours
  useEffect(() => {
    if (!user) return;

    const interval = setInterval(() => {
      const sessionStart = parseInt(localStorage.getItem('pipdesk_session_start') || '0', 10);
      if (sessionStart && Date.now() - sessionStart >= FIVE_HOURS_MS) {
        logout('Your 5-hour session has expired for security. Please sign in again.');
      }
    }, 30000); // Check every 30 seconds

    return () => clearInterval(interval);
  }, [user]);

  const finalizeAuth = (userObj, userToken) => {
    localStorage.setItem('pipdesk_auth_token', userToken);
    localStorage.setItem('pipdesk_user_obj', JSON.stringify(userObj));
    localStorage.setItem('pipdesk_session_start', Date.now().toString());
    setToken(userToken);
    setUser(userObj);
    setIsAuthModalOpen(false);
  };

  const login = async (email, password, { skipSetUser = false } = {}) => {
    setAuthError('');
    const cleanEmail = email.trim().toLowerCase();

    if (isSupabaseConfigured) {
      try {
        let { data, error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });

        // Automatic single retry on transient network fetch failure
        if (error && isNetworkFetchError(error)) {
          await new Promise((r) => setTimeout(r, 450));
          ({ data, error } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password,
          }));
        }

        if (error) {
          const msg = formatAuthErrorMessage(error);
          setAuthError(msg);
          throw new Error(msg);
        }

        const userObj = {
          id: data.user.id,
          email: data.user.email,
          name: data.user.user_metadata?.name || cleanEmail.split('@')[0],
        };

        if (!skipSetUser) {
          finalizeAuth(userObj, data.session.access_token);
        }
        return { user: userObj, token: data.session.access_token, data };
      } catch (err) {
        const msg = formatAuthErrorMessage(err);
        setAuthError(msg);
        throw err;
      }
    }

    // Fallback to Express backend if Supabase not configured
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, password }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Login failed');

      if (!skipSetUser) {
        finalizeAuth(data.user, data.token);
      }
      return data;
    } catch (err) {
      setAuthError(err.message);
      throw err;
    }
  };

  const register = async (email, password, name, { skipSetUser = false } = {}) => {
    setAuthError('');
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = (name && name.trim()) || cleanEmail.split('@')[0];

    if (isSupabaseConfigured) {
      try {
        let { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            data: { name: cleanName },
          },
        });

        if (error && isNetworkFetchError(error)) {
          await new Promise((r) => setTimeout(r, 450));
          ({ data, error } = await supabase.auth.signUp({
            email: cleanEmail,
            password,
            options: {
              data: { name: cleanName },
            },
          }));
        }

        if (error) {
          const msg = formatAuthErrorMessage(error);
          setAuthError(msg);
          throw new Error(msg);
        }

        // If session returned immediately (email confirmation disabled or auto-confirmed)
        if (data?.session) {
          const userObj = {
            id: data.user.id,
            email: data.user.email,
            name: cleanName,
          };
          if (!skipSetUser) {
            finalizeAuth(userObj, data.session.access_token);
          }
          return { user: userObj, token: data.session.access_token, data };
        } else if (data?.user) {
          // Try logging in directly
          try {
            return await login(cleanEmail, password, { skipSetUser });
          } catch {
            setAuthError('Account created! Please check your email or log in.');
          }
        }
        return data;
      } catch (err) {
        const msg = formatAuthErrorMessage(err);
        setAuthError(msg);
        throw err;
      }
    }

    // Fallback to Express backend
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, password, name: cleanName }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Registration failed');

      if (!skipSetUser) {
        finalizeAuth(data.user, data.token);
      }
      return data;
    } catch (err) {
      setAuthError(err.message);
      throw err;
    }
  };

  const logout = (reason = '') => {
    const cleanReason = typeof reason === 'string' ? reason : '';
    setLogoutReason(cleanReason);
    setIsLoggingOut(true);
  };

  const completeLogout = async () => {
    if (isSupabaseConfigured) {
      try {
        await supabase.auth.signOut();
      } catch { /* ignore */ }
    }
    localStorage.removeItem('pipdesk_auth_token');
    localStorage.removeItem('pipdesk_user_obj');
    localStorage.removeItem('pipdesk_session_start');
    setToken(null);
    setUser(null);
    setIsLoggingOut(false);
    if (logoutReason && typeof logoutReason === 'string') {
      setAuthError(logoutReason);
    }
    setLogoutReason('');
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: Boolean(user),
        isLoading,
        isAuthModalOpen,
        setIsAuthModalOpen,
        authError,
        setAuthError,
        login,
        register,
        logout,
        finalizeAuth,
        isLoggingOut,
      }}
    >
      {children}
      <LogoutModal
        isOpen={isLoggingOut}
        userName={user?.name || user?.email?.split('@')[0] || 'Trader'}
        reason={logoutReason}
        onComplete={completeLogout}
      />
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};
