import React, { createContext, useContext, useState, useEffect, useMemo } from 'react';
import confetti from 'canvas-confetti';
import { initialRules } from '../data/initialRules';
import { defaultTrades } from '../data/seedData';
import { calculateStats } from '../utils/calculations';
import { setLiveExchangeRate, LIVE_USD_TO_INR_RATE, compareTradesDescending } from '../utils/formatters';
import { useAuth } from './AuthContext';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { playWarningTone, playHeavyWarningSound } from '../utils/audioAlerts';
import { getEffectiveTradePips, getEffectiveTradeRR } from '../utils/pipsAndRR';
import { serializeTradesToCSV, parseTradesFromCSV } from '../utils/csvHelper';
import {
  validateBackupJSON,
  prepareTradesForAccount,
  deduplicateTrades,
  createFullBackupData,
} from '../utils/backupHelper';

export const AVAILABLE_THEMES = [
  {
    id: 'dark',
    name: 'Cyber Dark',
    category: '1) Dark mode',
    description: 'Deep terminal dark with vivid emerald profit accents',
    bgPreview: '#090e17',
    primaryPreview: '#12d586',
    borderPreview: '#1e2c3d',
  },
  {
    id: 'light',
    name: 'Clean Slate Light',
    category: '2) Light mode',
    description: 'Crisp, high-contrast modern light theme',
    bgPreview: '#f8fafc',
    primaryPreview: '#059669',
    borderPreview: '#cbd5e1',
  },
  {
    id: 'cyber-neon',
    name: 'Midnight Sapphire',
    category: '3) Colorful decent combo',
    description: 'Deep navy obsidian with electric cyan & violet highlights',
    bgPreview: '#0a0e1a',
    primaryPreview: '#06b6d4',
    borderPreview: '#243044',
  },
  {
    id: 'latte-cream',
    name: 'Warm Latte & White',
    category: '4) Brown & white combo',
    description: 'Warm linen cream and white with light mocha & caramel',
    bgPreview: '#f7f4ee',
    primaryPreview: '#b45309',
    borderPreview: '#ddd5c7',
  },
  {
    id: 'nordic-emerald',
    name: 'Nordic Forest',
    category: '5) Deep pine & mint',
    description: 'Evergreen spruce background with vibrant arctic mint accents',
    bgPreview: '#061412',
    primaryPreview: '#10b981',
    borderPreview: '#164640',
  },
  {
    id: 'luxury-gold',
    name: 'Royal Obsidian & Gold',
    category: '6) Luxury dark & gold',
    description: 'Pure velvet black with warm burnished gold accents',
    bgPreview: '#0c0c0e',
    primaryPreview: '#f59e0b',
    borderPreview: '#332f27',
  },
];

const TradingContext = createContext();

const parseTagsAndExitScreenshot = (raw) => {
  if (!raw) return { tags: [], exitScreenshot: null };
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (Array.isArray(parsed)) {
      return { tags: parsed, exitScreenshot: null };
    }
    if (parsed && typeof parsed === 'object') {
      return {
        tags: Array.isArray(parsed.tags) ? parsed.tags : [],
        exitScreenshot: parsed.exitScreenshot || null,
      };
    }
  } catch (e) {}
  return { tags: [], exitScreenshot: null };
};

const sanitizeTradeData = (t) => {
  if (!t) return t;
  const pips = getEffectiveTradePips(t);
  const rr = getEffectiveTradeRR(t);
  let pnl = t.pnl != null ? parseFloat(t.pnl) : null;

  // Auto-align P&L sign with realized Pips when entry & exit prices define the trade outcome
  if (pips !== null && pnl !== null && pnl !== 0) {
    if (pips < 0 && pnl > 0) {
      pnl = -Math.abs(pnl);
    } else if (pips > 0 && pnl < 0) {
      pnl = Math.abs(pnl);
    }
  }

  return {
    ...t,
    pnl,
    pips: pips !== null ? pips : t.pips,
    rMultiple: rr.ratio !== null ? rr.ratio : (t.stopLoss ? t.rMultiple : null),
  };
};

const safeLoadSaved = (raw) => {
  try {
    const list = JSON.parse(raw);
    if (Array.isArray(list)) return list.map(sanitizeTradeData).sort(compareTradesDescending);
  } catch (e) {}
  return [];
};

const dbToTrade = (r) => {
  const parsedMeta = parseTagsAndExitScreenshot(r.tags_json);
  const trade = {
    id: r.id,
    pair: r.pair,
    direction: r.direction,
    lots: parseFloat(r.lots) || 0,
    entryPrice: r.entry_price != null ? parseFloat(r.entry_price) : (r.entryPrice != null ? parseFloat(r.entryPrice) : undefined),
    exitPrice: r.exit_price != null ? parseFloat(r.exit_price) : (r.exitPrice != null ? parseFloat(r.exitPrice) : undefined),
    stopLoss: r.stop_loss != null ? parseFloat(r.stop_loss) : (r.stopLoss != null ? parseFloat(r.stopLoss) : undefined),
    takeProfit: r.take_profit != null ? parseFloat(r.take_profit) : (r.takeProfit != null ? parseFloat(r.takeProfit) : undefined),
    pnl: r.pnl != null ? parseFloat(r.pnl) : 0,
    pips: r.pips != null ? parseFloat(r.pips) : null,
    rMultiple: r.r_multiple != null ? parseFloat(r.r_multiple) : (r.rMultiple != null ? parseFloat(r.rMultiple) : null),
    date: r.date,
    time: r.time,
    session: r.session,
    status: r.status || 'CLOSED',
    setupTag: r.setup_tag || r.setupTag,
    tags: parsedMeta.tags,
    emotion: r.emotion,
    notes: r.notes,
    screenshot: r.screenshot,
    exitScreenshot: r.exit_screenshot || parsedMeta.exitScreenshot || r.exitScreenshot || null,
    followedPlan: r.followed_plan !== undefined ? Boolean(r.followed_plan) : Boolean(r.followedPlan),
  };
  return sanitizeTradeData(trade);
};

const tradeToDb = (t, userId) => ({
  id: t.id,
  user_id: userId,
  pair: t.pair,
  direction: t.direction,
  lots: t.lots,
  entry_price: t.entryPrice != null ? t.entryPrice : null,
  exit_price: t.exitPrice != null ? t.exitPrice : null,
  stop_loss: t.stopLoss != null ? t.stopLoss : null,
  take_profit: t.takeProfit != null ? t.takeProfit : null,
  pnl: t.pnl != null ? t.pnl : 0,
  pips: t.pips != null ? t.pips : null,
  r_multiple: t.rMultiple != null ? t.rMultiple : null,
  date: t.date,
  time: t.time || null,
  session: t.session || null,
  status: t.status || 'CLOSED',
  setup_tag: t.setupTag || null,
  tags_json: JSON.stringify({
    tags: t.tags || [],
    exitScreenshot: t.exitScreenshot || null,
  }),
  emotion: t.emotion || null,
  notes: t.notes || '',
  screenshot: t.screenshot || null,
  exit_screenshot: t.exitScreenshot || null,
  followed_plan: t.followedPlan ? true : false,
});

export const TradingProvider = ({ children }) => {
  // Live market USD to INR conversion rate
  const [usdToInrRate, setUsdToInrRateState] = useState(() => {
    try {
      const saved = localStorage.getItem('fx_usd_inr_rate');
      const val = saved ? parseFloat(saved) : LIVE_USD_TO_INR_RATE;
      setLiveExchangeRate(val);
      return val;
    } catch {
      return LIVE_USD_TO_INR_RATE;
    }
  });

  const setUsdToInrRate = (rate) => {
    const val = parseFloat(rate);
    if (!isNaN(val) && val > 0) {
      setUsdToInrRateState(val);
      setLiveExchangeRate(val);
      localStorage.setItem('fx_usd_inr_rate', val);
    }
  };

  // Fetch real market exchange rate on load
  useEffect(() => {
    fetch('https://open.er-api.com/v6/latest/USD')
      .then((res) => res.json())
      .then((data) => {
        if (data?.rates?.INR) {
          const live = parseFloat(data.rates.INR.toFixed(2));
          setUsdToInrRate(live);
        }
      })
      .catch((err) => {
        console.warn('Using baseline live rate 93.51:', err);
      });
  }, []);

  const { token, user, isLoading: isAuthLoading } = useAuth();

  // Load user trades (preloaded instantly from local cache so there is NO empty flash on refresh)
  const [trades, setTrades] = useState(() => {
    try {
      const savedUserStr = localStorage.getItem('pipdesk_user_obj');
      const savedUser = savedUserStr ? JSON.parse(savedUserStr) : null;
      if (savedUser?.id) {
        const cached = localStorage.getItem(`pipdesk_trades_${savedUser.id}`);
        if (cached) {
          return safeLoadSaved(cached);
        }
      }
    } catch (e) {}
    return [];
  });
  const [isTradesLoading, setIsTradesLoading] = useState(true);
  const [rules, setRules] = useState(initialRules);
  const [lightbox, setLightbox] = useState(null);

  const loadSampleTrades = async () => {
    const formatted = defaultTrades.map((t, idx) => ({
      id: t.id || `tr-sample-${Date.now()}-${idx}`,
      pair: (t.pair || 'XAUUSD').toUpperCase(),
      direction: (t.direction || 'BUY').toUpperCase(),
      lots: parseFloat(t.lots) || 0.1,
      entryPrice: parseFloat(t.entry_price || t.entryPrice) || 0,
      exitPrice: t.exit_price != null ? parseFloat(t.exit_price) : (t.exitPrice != null ? parseFloat(t.exitPrice) : null),
      stopLoss: t.stop_loss != null ? parseFloat(t.stop_loss) : (t.stopLoss != null ? parseFloat(t.stopLoss) : null),
      takeProfit: t.take_profit != null ? parseFloat(t.take_profit) : (t.takeProfit != null ? parseFloat(t.takeProfit) : null),
      pnl: t.pnl != null ? parseFloat(t.pnl) : (t.status === 'open' ? null : 0),
      pips: t.pips != null ? parseFloat(t.pips) : null,
      rMultiple: t.r_multiple != null ? parseFloat(t.r_multiple) : null,
      date: t.closed_at || t.opened_at || new Date().toISOString().slice(0, 10),
      session: t.session === 'london' ? 'London' : t.session === 'newyork' ? 'New York' : t.session === 'tokyo' ? 'Tokyo' : t.session === 'sydney' ? 'Sydney' : 'London/NY Overlap',
      status: (t.status || (t.pnl != null ? 'closed' : 'open')).toUpperCase(),
      setupTag: (t.tags && t.tags[0]) || 'trend',
      tags: t.tags || [],
      emotion: t.emotion || 'calm',
      notes: t.notes || 'Sample trade — explore freely.',
      screenshot: t.screenshot_path || '',
      exitScreenshot: null,
      followedPlan: Boolean(t.followed_plan),
    }));

    setTrades(formatted.sort(compareTradesDescending));
    if (user?.id) {
      localStorage.setItem(`pipdesk_trades_${user.id}`, JSON.stringify(formatted));
    }
  };

  // Load trades and rules from Supabase Cloud DB or local fallback
  useEffect(() => {
    if (!user) {
      if (!isAuthLoading) {
        setTrades([]);
        setRules(initialRules);
        setIsTradesLoading(false);
      }
      return;
    }

    const loadData = async () => {
      // 1. Supabase Cloud DB Mode
      if (isSupabaseConfigured && user.id) {
        try {
          const { data: tradesData, error: tradesErr } = await supabase
            .from('trades')
            .select('*')
            .eq('user_id', user.id)
            .order('date', { ascending: false });

          if (!tradesErr && Array.isArray(tradesData)) {
            const mapped = tradesData.map(dbToTrade);
            // Merge with local storage cache so exitScreenshot is never lost on refresh
            const savedRaw = localStorage.getItem(`pipdesk_trades_${user.id}`);
            if (savedRaw) {
              try {
                const savedList = JSON.parse(savedRaw);
                const savedMap = new Map(savedList.map((t) => [t.id, t]));
                mapped.forEach((t) => {
                  const local = savedMap.get(t.id);
                  if (local?.exitScreenshot && !t.exitScreenshot) {
                    t.exitScreenshot = local.exitScreenshot;
                  }
                });
              } catch (e) {}
            }
            setTrades(mapped.sort(compareTradesDescending));
          } else {
            // Fallback to local storage for this user
            const saved = localStorage.getItem(`pipdesk_trades_${user.id}`);
            if (saved) setTrades(safeLoadSaved(saved));
          }

          const { data: rulesData, error: rulesErr } = await supabase
            .from('rules')
            .select('*')
            .eq('user_id', user.id)
            .order('num', { ascending: true });

          if (!rulesErr && Array.isArray(rulesData) && rulesData.length > 0) {
            setRules(rulesData);
          } else if (!rulesErr && Array.isArray(rulesData) && rulesData.length === 0) {
            // Seed default rules for new user
            const seed = initialRules.map((r) => ({
              id: `rule-${Date.now()}-${r.num}`,
              user_id: user.id,
              num: r.num,
              text: r.text,
              active: true,
            }));
            await supabase.from('rules').insert(seed);
            setRules(seed);
          }
        } catch (err) {
          console.warn('Supabase fetch failed, fallback to local cache:', err);
          const saved = localStorage.getItem(`pipdesk_trades_${user.id}`);
          if (saved) setTrades(safeLoadSaved(saved));
        } finally {
          setIsTradesLoading(false);
        }
        return;
      }

      // 2. Express Backend Fallback
      if (token) {
        try {
          const res = await fetch('/api/trades', {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (res.ok) {
            const data = await res.json();
            if (data?.trades) setTrades(data.trades.map(sanitizeTradeData).sort(compareTradesDescending));
          }
        } catch (err) {
          console.warn('Could not load trades from API:', err);
        } finally {
          setIsTradesLoading(false);
        }

        try {
          const res = await fetch('/api/rules', {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (res.ok) {
            const data = await res.json();
            if (data?.rules) setRules(data.rules);
          }
        } catch (err) {
          console.warn('Could not load rules from API:', err);
        }
      }
    };

    loadData();
  }, [user, token, isAuthLoading]);

  const [currency, setCurrency] = useState(() => {
    try {
      return localStorage.getItem('pipdesk_currency_v1') || 'USD';
    } catch {
      return 'USD';
    }
  });

  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('pipdesk_theme_v1') || 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('pipdesk_theme_v1', theme);
      document.documentElement.setAttribute('data-theme', theme);
      if (theme === 'light' || theme === 'latte-cream') {
        document.documentElement.classList.remove('dark');
        document.documentElement.classList.add('light');
      } else {
        document.documentElement.classList.remove('light');
        document.documentElement.classList.add('dark');
      }
    } catch (e) {
      console.warn('Could not save theme to localStorage:', e);
    }
  }, [theme]);

  const [currentTab, setCurrentTab] = useState('dashboard');

  // Modals
  const [isLogTradeOpen, setIsLogTradeOpen] = useState(false);
  const [tradeToClose, setTradeToClose] = useState(null);
  const [tradeToEdit, setTradeToEdit] = useState(null);
  const [tradeToDelete, setTradeToDelete] = useState(null);
  const [calendarDayModal, setCalendarDayModal] = useState({ isOpen: false, day: null, dateStr: '', trades: [] });
  const [isImportExportOpen, setIsImportExportOpen] = useState(false);
  const [isScanModalOpen, setIsScanModalOpen] = useState(false);

  // Sync to local cache per user
  useEffect(() => {
    if (user?.id) {
      try {
        localStorage.setItem(`pipdesk_trades_${user.id}`, JSON.stringify(trades));
      } catch (e) {
        console.error('Failed to save trades to local cache', e);
      }
    }
  }, [trades, user]);

  useEffect(() => {
    try {
      localStorage.setItem('pipdesk_currency_v1', currency);
    } catch (e) {
      console.error('Failed to save currency to localStorage', e);
    }
  }, [currency]);

  // Derived statistics
  const stats = useMemo(() => calculateStats(trades), [trades]);

  // Discipline & Overtrading Protection: minimum 3 trades warning, 5 trades lock
  // knr4ul@gmail.com is granted an exemption from the daily 5-trade limit
  const isExemptFromDailyLimit = useMemo(() => {
    const userEmail = (user?.email || '').toLowerCase().trim();
    if (userEmail === 'knr4ul@gmail.com') return true;
    try {
      const savedUserStr = localStorage.getItem('pipdesk_user_obj');
      if (savedUserStr) {
        const saved = JSON.parse(savedUserStr);
        if ((saved?.email || '').toLowerCase().trim() === 'knr4ul@gmail.com') {
          return true;
        }
      }
    } catch {}
    return false;
  }, [user?.email]);

  const getLocalTodayStr = () => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const todayDateStr = getLocalTodayStr();

  const todayTrades = useMemo(() => {
    return trades.filter((t) => {
      const dateVal = t.date || t.opened_at || (t.closed_at ? t.closed_at.slice(0, 10) : '');
      return dateVal && dateVal.slice(0, 10) === todayDateStr;
    });
  }, [trades, todayDateStr]);

  const todayTradesCount = todayTrades.length;
  const isDailyLocked = isExemptFromDailyLimit ? false : todayTradesCount >= 5;
  const isDailyWarning = isExemptFromDailyLimit ? false : (todayTradesCount >= 3 && todayTradesCount < 5);

  const [disciplineAlert, setDisciplineAlert] = useState({
    isOpen: false,
    type: 'warning',
    count: 0,
    message: '',
  });

  const dismissDisciplineAlert = () => {
    setDisciplineAlert((prev) => ({ ...prev, isOpen: false }));
  };

  const triggerDisciplineAlert = (type, count) => {
    if (isExemptFromDailyLimit) return;
    if (type === 'lock') {
      playHeavyWarningSound();
      setDisciplineAlert({
        isOpen: true,
        type: 'lock',
        count: count >= 5 ? count : 5,
        message: 'Emotions control cheysuko! Trades enduku enter avutunavuu think cheysuko!',
      });
    } else {
      playWarningTone();
      setDisciplineAlert({
        isOpen: true,
        type: 'warning',
        count: count,
        message: 'Emotions control cheysuko! Trades enduku enter avutunavuu think cheysuko!',
      });
    }
  };

  // Confetti helper
  const triggerWinCelebration = () => {
    try {
      confetti({
        particleCount: 80,
        spread: 60,
        origin: { y: 0.8 },
        colors: ['#00f098', '#10b981', '#34d399', '#ffffff'],
      });
    } catch (e) {
      // ignore
    }
  };

  // Actions
  const logTrade = async (newTrade) => {
    const currentTodayStr = getLocalTodayStr();
    const currentTodayCount = trades.filter((t) => {
      const dateVal = t.date || t.opened_at || (t.closed_at ? t.closed_at.slice(0, 10) : '');
      return dateVal && dateVal.slice(0, 10) === currentTodayStr;
    }).length;

    // Check if daily limit reached
    if (!isExemptFromDailyLimit && currentTodayCount >= 5) {
      triggerDisciplineAlert('lock', currentTodayCount);
      return { success: false, error: 'Daily limit reached (5/5 trades).' };
    }

    const tradeWithId = sanitizeTradeData({
      ...newTrade,
      id: newTrade.id || `tr-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
    });

    if (isSupabaseConfigured && user?.id) {
      try {
        const dbPayload = tradeToDb(tradeWithId, user.id);
        let { error } = await supabase.from('trades').insert([dbPayload]);
        if (error && error.message?.includes('exit_screenshot')) {
          delete dbPayload.exit_screenshot;
          ({ error } = await supabase.from('trades').insert([dbPayload]));
        }
        if (error) {
          console.error('Supabase insert error:', error);
          return { success: false, error: error.message || 'Failed to save trade to cloud database.' };
        }
      } catch (err) {
        console.error('Supabase insert failed:', err);
        return { success: false, error: err.message || 'Failed to save trade to cloud database.' };
      }
    } else if (token) {
      try {
        const res = await fetch('/api/trades', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(tradeWithId),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          return { success: false, error: errData.error || 'Failed to save trade to server.' };
        }
      } catch (err) {
        console.error('Failed to sync trade to DB:', err);
        return { success: false, error: err.message || 'Network error while saving trade.' };
      }
    }

    setTrades((prev) => [tradeWithId, ...prev].sort(compareTradesDescending));

    // Check trade count for today
    if (!isExemptFromDailyLimit) {
      const tradeDateVal = tradeWithId.date || tradeWithId.opened_at || (tradeWithId.closed_at ? tradeWithId.closed_at.slice(0, 10) : '');
      const isTodayTrade = !tradeDateVal || tradeDateVal.slice(0, 10) === currentTodayStr;
      const newCount = isTodayTrade ? currentTodayCount + 1 : currentTodayCount;

      if (newCount >= 5) {
        setTimeout(() => {
          triggerDisciplineAlert('lock', newCount);
        }, 350);
      } else if (newCount >= 3) {
        setTimeout(() => {
          triggerDisciplineAlert('warning', newCount);
        }, 350);
      }
    }

    if (tradeWithId.status === 'CLOSED' && tradeWithId.pnl > 0) {
      triggerWinCelebration();
    }

    return { success: true, trade: tradeWithId };
  };

  const logMultipleTrades = async (newTrades) => {
    if (!Array.isArray(newTrades) || newTrades.length === 0) return 0;

    const formattedTrades = newTrades.map((t, idx) => sanitizeTradeData({
      ...t,
      id: t.id && !t.id.startsWith('ocr-') && !t.id.startsWith('sample-')
        ? t.id
        : `tr-${Date.now()}-${idx}-${Math.random().toString(36).substr(2, 4)}`,
    }));

    setTrades((prev) => [...formattedTrades, ...prev].sort(compareTradesDescending));

    if (isSupabaseConfigured && user?.id) {
      try {
        const rows = formattedTrades.map((t) => tradeToDb(t, user.id));
        await supabase.from('trades').insert(rows);
      } catch (err) {
        console.warn('Supabase batch insert failed:', err);
      }
    } else if (token) {
      try {
        await fetch('/api/trades/batch', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ trades: formattedTrades }),
        });
      } catch (err) {
        console.warn('Failed to sync batch trades to DB:', err);
      }
    }

    const netPnl = formattedTrades.reduce((acc, t) => acc + (parseFloat(t.pnl) || 0), 0);
    if (netPnl > 0) {
      triggerWinCelebration();
    }
    return formattedTrades.length;
  };

  const closeTrade = async (tradeId, closeData) => {
    const existingTrade = trades.find((t) => t.id === tradeId);
    const updatedTradeObj = existingTrade
      ? sanitizeTradeData({
          ...existingTrade,
          ...closeData,
          status: 'CLOSED',
        })
      : null;

    setTrades((prev) =>
      prev.map((trade) => {
        if (trade.id === tradeId) {
          return sanitizeTradeData({
            ...trade,
            ...closeData,
            status: 'CLOSED',
          });
        }
        return trade;
      }).sort(compareTradesDescending)
    );

    if (updatedTradeObj?.pnl > 0) {
      triggerWinCelebration();
    }

    if (isSupabaseConfigured && user?.id) {
      try {
        const payload = {
          exit_price: updatedTradeObj?.exitPrice ?? closeData.exitPrice,
          pnl: updatedTradeObj?.pnl ?? closeData.pnl,
          pips: updatedTradeObj?.pips ?? closeData.pips,
          r_multiple: updatedTradeObj?.rMultiple ?? closeData.rMultiple,
          status: 'CLOSED',
          followed_plan: Boolean(closeData.followedPlan ?? updatedTradeObj?.followedPlan),
          tags_json: JSON.stringify({
            tags: updatedTradeObj?.tags || [],
            exitScreenshot: closeData.exitScreenshot || updatedTradeObj?.exitScreenshot || null,
          }),
        };
        if (closeData.date) {
          payload.date = closeData.date;
        }
        if (closeData.time) {
          payload.time = closeData.time;
        }
        if (closeData.exitScreenshot) {
          payload.exit_screenshot = closeData.exitScreenshot;
        }
        if (closeData.notes !== undefined) {
          payload.notes = closeData.notes;
        }
        const { error } = await supabase
          .from('trades')
          .update(payload)
          .eq('id', tradeId)
          .eq('user_id', user.id);

        if (error && error.message?.includes('exit_screenshot')) {
          delete payload.exit_screenshot;
          await supabase.from('trades').update(payload).eq('id', tradeId).eq('user_id', user.id);
        }
      } catch (err) {
        console.warn('Supabase close trade failed:', err);
      }
    } else if (token) {
      try {
        await fetch(`/api/trades/${tradeId}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(updatedTradeObj || { ...closeData, status: 'CLOSED' }),
        });
      } catch (err) {
        console.warn('Failed to update close trade in DB:', err);
      }
    }

    setTradeToClose(null);
  };

  const updateTrade = async (tradeId, updatedData) => {
    setTrades((prev) =>
      prev.map((trade) => (trade.id === tradeId ? sanitizeTradeData({ ...trade, ...updatedData }) : trade)).sort(compareTradesDescending)
    );

    if (isSupabaseConfigured && user?.id) {
      try {
        const dbPayload = tradeToDb({ id: tradeId, ...updatedData }, user.id);
        delete dbPayload.id;
        delete dbPayload.user_id;
        const { error } = await supabase.from('trades').update(dbPayload).eq('id', tradeId).eq('user_id', user.id);
        if (error && error.message?.includes('exit_screenshot')) {
          delete dbPayload.exit_screenshot;
          await supabase.from('trades').update(dbPayload).eq('id', tradeId).eq('user_id', user.id);
        }
      } catch (err) {
        console.warn('Supabase update trade failed:', err);
      }
    } else if (token) {
      try {
        await fetch(`/api/trades/${tradeId}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(updatedData),
        });
      } catch (err) {
        console.warn('Failed to update trade in DB:', err);
      }
    }

    setTradeToEdit(null);
  };

  const deleteTrade = async (tradeId) => {
    setTrades((prev) => prev.filter((trade) => trade.id !== tradeId));

    if (isSupabaseConfigured && user?.id) {
      try {
        await supabase.from('trades').delete().eq('id', tradeId).eq('user_id', user.id);
      } catch (err) {
        console.warn('Supabase delete trade failed:', err);
      }
    } else if (token) {
      try {
        await fetch(`/api/trades/${tradeId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch (err) {
        console.warn('Failed to delete trade in DB:', err);
      }
    }

    setTradeToDelete(null);
  };

  const deleteMultipleTrades = async (tradeIds) => {
    if (!Array.isArray(tradeIds) || tradeIds.length === 0) return;
    const idSet = new Set(tradeIds);
    setTrades((prev) => prev.filter((trade) => !idSet.has(trade.id)));

    if (isSupabaseConfigured && user?.id) {
      try {
        await supabase.from('trades').delete().in('id', tradeIds).eq('user_id', user.id);
      } catch (err) {
        console.warn('Supabase bulk delete failed:', err);
      }
    } else if (token) {
      for (const id of tradeIds) {
        fetch(`/api/trades/${id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => {});
      }
    }
  };

  const clearAllTrades = async () => {
    setTrades([]);
    if (user?.id) {
      localStorage.removeItem(`pipdesk_trades_${user.id}`);
    }

    if (isSupabaseConfigured && user?.id) {
      try {
        await supabase.from('trades').delete().eq('user_id', user.id);
      } catch (err) {
        console.warn('Supabase clear trades failed:', err);
      }
    } else if (token) {
      try {
        await fetch('/api/trades', {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch (err) {
        console.warn('Failed to clear trades in DB:', err);
      }
    }
  };

  const toggleRule = async (ruleId) => {
    let nextActive = true;
    setRules((prev) =>
      prev.map((r) => {
        if (r.id === ruleId) {
          nextActive = !r.active;
          return { ...r, active: nextActive };
        }
        return r;
      })
    );

    if (isSupabaseConfigured && user?.id) {
      try {
        await supabase.from('rules').update({ active: nextActive }).eq('id', ruleId).eq('user_id', user.id);
      } catch (err) {
        console.warn('Supabase toggle rule failed:', err);
      }
    } else if (token) {
      try {
        await fetch(`/api/rules/${ruleId}/toggle`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch (err) {
        console.warn('Failed to toggle rule in DB:', err);
      }
    }
  };

  const addRule = async (text) => {
    if (!text.trim()) return;
    const nextNum = String(rules.length + 1).padStart(2, '0');
    const tempId = `rule-${Date.now()}`;
    const newRule = {
      id: tempId,
      num: nextNum,
      text: text.trim(),
      active: true,
    };

    setRules((prev) => [...prev, newRule]);

    if (isSupabaseConfigured && user?.id) {
      try {
        await supabase.from('rules').insert([{
          id: tempId,
          user_id: user.id,
          num: nextNum,
          text: text.trim(),
          active: true,
        }]);
      } catch (err) {
        console.warn('Supabase add rule failed:', err);
      }
    } else if (token) {
      try {
        const res = await fetch('/api/rules', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ text }),
        });
        if (res.ok) {
          const data = await res.json();
          setRules((prev) => prev.map((r) => (r.id === tempId ? data.rule : r)));
        }
      } catch (err) {
        console.warn('Failed to add rule to DB:', err);
      }
    }
  };

  const deleteRule = async (ruleId) => {
    setRules((prev) =>
      prev
        .filter((r) => r.id !== ruleId)
        .map((r, index) => ({
          ...r,
          num: String(index + 1).padStart(2, '0'),
        }))
    );

    if (isSupabaseConfigured && user?.id) {
      try {
        await supabase.from('rules').delete().eq('id', ruleId).eq('user_id', user.id);
      } catch (err) {
        console.warn('Supabase delete rule failed:', err);
      }
    } else if (token) {
      try {
        await fetch(`/api/rules/${ruleId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch (err) {
        console.warn('Failed to delete rule in DB:', err);
      }
    }
  };

  const resetToDefaults = () => {
    setTrades([]);
    setRules(initialRules);
    setCurrency('USD');
  };

  const exportCSV = () => {
    const csvContent = serializeTradesToCSV(trades);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `pipdesk-trades-${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const exportBackupJSON = () => {
    const backupData = createFullBackupData(trades, rules, currency, theme);
    const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `pipdesk-full-backup-with-images-${new Date().toISOString().slice(0, 10)}.json`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const restoreBackup = async ({ trades: incomingTrades = [], rules: incomingRules = [], settings = {}, mode = 'replace' }) => {
    if (!Array.isArray(incomingTrades)) return { success: false, count: 0, error: 'Invalid trades payload' };

    // 1. Prepare trades: generate new unique IDs for target account so Account A's IDs never collide
    const preparedTrades = prepareTradesForAccount(incomingTrades, user?.id, { generateNewIds: true })
      .map(sanitizeTradeData);

    let finalTrades = [];
    let duplicatesSkipped = 0;

    if (mode === 'replace') {
      finalTrades = [...preparedTrades].sort(compareTradesDescending);
      setTrades(finalTrades);

      if (Array.isArray(incomingRules) && incomingRules.length > 0) {
        setRules(incomingRules);
      }

      if (settings?.currency) {
        setCurrency(settings.currency);
        try { localStorage.setItem('pipdesk_currency_v1', settings.currency); } catch {}
      }

      // Update local cache
      if (user?.id) {
        try {
          localStorage.setItem(`pipdesk_trades_${user.id}`, JSON.stringify(finalTrades));
        } catch (e) {
          console.warn('Failed to cache trades to localStorage:', e);
        }
      }

      // Sync to Supabase if configured
      if (isSupabaseConfigured && user?.id) {
        try {
          await supabase.from('trades').delete().eq('user_id', user.id);
          const rows = finalTrades.map((t) => tradeToDb(t, user.id));
          if (rows.length > 0) {
            await supabase.from('trades').insert(rows);
          }
          if (Array.isArray(incomingRules) && incomingRules.length > 0) {
            await supabase.from('rules').delete().eq('user_id', user.id);
            const ruleRows = incomingRules.map((r, idx) => ({
              id: `rule-${Date.now()}-${idx}`,
              user_id: user.id,
              num: r.num || String(idx + 1).padStart(2, '0'),
              text: r.text || '',
              active: r.active !== false,
            }));
            await supabase.from('rules').insert(ruleRows);
          }
        } catch (err) {
          console.warn('Supabase restore failed:', err);
        }
      } else if (token) {
        try {
          await fetch('/api/trades/restore', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              trades: finalTrades,
              rules: incomingRules,
              mode: 'replace',
            }),
          });
        } catch (err) {
          console.warn('Backend restore failed:', err);
        }
      }
    } else {
      // Append / Merge mode
      const dedupe = deduplicateTrades(trades, preparedTrades);
      duplicatesSkipped = dedupe.duplicatesSkipped;
      finalTrades = [...dedupe.uniqueTrades, ...trades].sort(compareTradesDescending);
      setTrades(finalTrades);

      if (user?.id) {
        try {
          localStorage.setItem(`pipdesk_trades_${user.id}`, JSON.stringify(finalTrades));
        } catch (e) {
          console.warn('Failed to cache trades to localStorage:', e);
        }
      }

      if (dedupe.uniqueTrades.length > 0) {
        if (isSupabaseConfigured && user?.id) {
          try {
            const rows = dedupe.uniqueTrades.map((t) => tradeToDb(t, user.id));
            await supabase.from('trades').insert(rows);
          } catch (err) {
            console.warn('Supabase append failed:', err);
          }
        } else if (token) {
          try {
            await fetch('/api/trades/batch', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({ trades: dedupe.uniqueTrades }),
            });
          } catch (err) {
            console.warn('Backend batch import failed:', err);
          }
        }
      }
    }

    return {
      success: true,
      count: mode === 'replace' ? finalTrades.length : (finalTrades.length - trades.length),
      totalCount: finalTrades.length,
      duplicatesSkipped,
    };
  };

  const importTrades = async (importedList, mode = 'replace') => {
    if (!Array.isArray(importedList) || importedList.length === 0) return 0;
    const res = await restoreBackup({ trades: importedList, rules: [], mode });
    return res.count;
  };

  return (
    <TradingContext.Provider
      value={{
        trades,
        isTradesLoading,
        rules,
        currency,
        setCurrency,
        theme,
        setTheme,
        usdToInrRate,
        setUsdToInrRate,
        currentTab,
        setCurrentTab,
        stats,
        isLogTradeOpen,
        setIsLogTradeOpen,
        tradeToClose,
        setTradeToClose,
        tradeToEdit,
        setTradeToEdit,
        tradeToDelete,
        setTradeToDelete,
        calendarDayModal,
        setCalendarDayModal,
        isImportExportOpen,
        setIsImportExportOpen,
        isScanModalOpen,
        setIsScanModalOpen,
        logTrade,
        logMultipleTrades,
        closeTrade,
        updateTrade,
        deleteTrade,
        deleteMultipleTrades,
        clearAllTrades,
        toggleRule,
        addRule,
        deleteRule,
        resetToDefaults,
        exportCSV,
        exportBackupJSON,
        importTrades,
        restoreBackup,
        lightbox,
        setLightbox,
        loadSampleTrades,
        todayTradesCount,
        isDailyLocked,
        isDailyWarning,
        isExemptFromDailyLimit,
        disciplineAlert,
        triggerDisciplineAlert,
        dismissDisciplineAlert,
      }}
    >
      {children}
    </TradingContext.Provider>
  );
};

export const useTrading = () => {
  const context = useContext(TradingContext);
  if (!context) {
    throw new Error('useTrading must be used within TradingProvider');
  }
  return context;
};
