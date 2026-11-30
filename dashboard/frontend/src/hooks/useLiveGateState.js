import { useCallback, useEffect, useRef, useState } from 'react';
import { checkApiHealth, extractApiError, fetchGateLiveState } from '../services/api.js';
import { supabase } from '../services/supabase.js';

const EMPTY_STATE = {
  parkedCount: 0,
  maxCapacity: 50,
  aiStreamUrl: '',
  aiStreamUpdatedAt: null,
  latestOverall: null,
  latestByDirection: {
    entry: null,
    exit: null,
  },
  recentFeed: [],
  meta: null,
};

function extractSyncedStreamUrl(raw) {
  const match = String(raw || '').match(/https:\/\/[^\s"'<>]+/i);
  if (!match) return '';
  try {
    const parsed = new URL(match[0]);
    if (parsed.protocol !== 'https:') return '';
    return parsed.origin.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function rememberEventId(idSet, id) {
  if (id === undefined || id === null) return true;
  if (idSet.has(id)) return false;
  idSet.add(id);
  if (idSet.size > 100) {
    const first = idSet.values().next().value;
    idSet.delete(first);
  }
  return true;
}

export function useLiveGateState({ onParkingEvent, onSecurityAlert } = {}) {
  const [gateState, setGateState] = useState(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [apiStatus, setApiStatus] = useState('checking'); // 'checking' | 'connected' | 'disconnected'
  const [apiStatusDetail, setApiStatusDetail] = useState('Đang kiểm tra kết nối máy chủ API…');
  const [realtimeSubscribed, setRealtimeSubscribed] = useState(false);

  const onParkingEventRef = useRef(onParkingEvent);
  const onSecurityAlertRef = useRef(onSecurityAlert);
  onParkingEventRef.current = onParkingEvent;
  onSecurityAlertRef.current = onSecurityAlert;

  const abortControllerRef = useRef(null);
  const debounceTimerRef = useRef(null);
  const signedUrlExpiresAtRef = useRef(0);
  const realtimeSubscribedRef = useRef(false);
  const apiStatusRef = useRef('checking');
  const seenParkingIdsRef = useRef(new Set());
  const seenSystemIdsRef = useRef(new Set());

  const loadGateState = useCallback(async ({ silent = false } = {}) => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (!silent) {
      setIsRefreshing(true);
    }

    try {
      const data = await fetchGateLiveState({ signal: controller.signal });
      if (controller.signal.aborted) return;

      setGateState({
        parkedCount: data?.parkedCount ?? 0,
        maxCapacity: data?.maxCapacity ?? 50,
        aiStreamUrl: data?.aiStreamUrl || '',
        aiStreamUpdatedAt: data?.aiStreamUpdatedAt || null,
        latestOverall: data?.latestOverall || null,
        latestByDirection: {
          entry: data?.latestByDirection?.entry || null,
          exit: data?.latestByDirection?.exit || null,
        },
        recentFeed: Array.isArray(data?.recentFeed) ? data.recentFeed : [],
        meta: data?.meta || null,
      });

      const expiryTs = Date.parse(data?.meta?.signedUrlExpiresAt || '');
      signedUrlExpiresAtRef.current = Number.isNaN(expiryTs)
        ? Date.now() + 50 * 60 * 1000
        : expiryTs;

      setError(null);
      apiStatusRef.current = 'connected';
      setApiStatus('connected');
      setApiStatusDetail('Máy chủ API đang hoạt động bình thường');
    } catch (fetchErr) {
      if (controller.signal.aborted) return;
      const parsed = extractApiError(fetchErr);
      if (!parsed) return;
      setError(parsed);
      if (parsed.code === 'NETWORK_ERROR' || parsed.code === 'SERVER_ERROR') {
        apiStatusRef.current = 'disconnected';
        setApiStatus('disconnected');
        setApiStatusDetail(parsed.message);
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setIsRefreshing(false);
      }
    }
  }, []);

  const scheduleSilentRefresh = useCallback(() => {
    window.clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = window.setTimeout(() => {
      loadGateState({ silent: true });
    }, 250);
  }, [loadGateState]);

  const verifyApiHealth = useCallback(async (signal) => {
    try {
      const data = await checkApiHealth({ signal });
      if (data?.ok) {
        apiStatusRef.current = 'connected';
        setApiStatus('connected');
        setApiStatusDetail('Máy chủ API đang hoạt động bình thường');
      } else {
        apiStatusRef.current = 'disconnected';
        setApiStatus('disconnected');
        setApiStatusDetail('Máy chủ API phản hồi trạng thái bất thường');
      }
    } catch (healthErr) {
      const parsed = extractApiError(healthErr);
      if (!parsed) return;
      apiStatusRef.current = 'disconnected';
      setApiStatus('disconnected');
      setApiStatusDetail(parsed.message);
    }
  }, []);

  // Initial load & smart fallback polling when tab is visible
  useEffect(() => {
    loadGateState({ silent: false });
    const healthController = new AbortController();
    verifyApiHealth(healthController.signal);

    const fallbackInterval = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const signedUrlExpired =
        signedUrlExpiresAtRef.current > 0 && Date.now() >= signedUrlExpiresAtRef.current;
      if (!realtimeSubscribedRef.current || apiStatusRef.current === 'disconnected' || signedUrlExpired) {
        loadGateState({ silent: true });
      }
    }, 15000);

    const healthInterval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        verifyApiHealth();
      }
    }, 30000);

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      const signedUrlExpired =
        signedUrlExpiresAtRef.current > 0 && Date.now() >= signedUrlExpiresAtRef.current;
      if (!realtimeSubscribedRef.current || apiStatusRef.current === 'disconnected' || signedUrlExpired) {
        loadGateState({ silent: true });
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      healthController.abort();
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      window.clearTimeout(debounceTimerRef.current);
      window.clearInterval(fallbackInterval);
      window.clearInterval(healthInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [loadGateState, verifyApiHealth]);

  // Supabase Realtime subscription on parking_logs & system_logs
  useEffect(() => {
    if (!supabase) {
      realtimeSubscribedRef.current = false;
      setRealtimeSubscribed(false);
      return undefined;
    }

    const channel = supabase
      .channel('gate-control-live-state')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'parking_logs' },
        (payload) => {
          const row = payload?.new;
          if (!row || !rememberEventId(seenParkingIdsRef.current, row.id)) return;
          onParkingEventRef.current?.(row);
          scheduleSilentRefresh();
        },
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'system_logs' },
        (payload) => {
          const row = payload?.new;
          if (!row || !rememberEventId(seenSystemIdsRef.current, row.id)) return;
          const actionType = String(row.action_type || '').toUpperCase();
          if (actionType === 'EDGE_TUNNEL_SYNC') {
            const syncedUrl = extractSyncedStreamUrl(row.description);
            if (syncedUrl) {
              setGateState((prev) => ({
                ...prev,
                aiStreamUrl: syncedUrl,
                aiStreamUpdatedAt: row.created_at || null,
              }));
            }
            scheduleSilentRefresh();
            return;
          }
          const desc = String(row.description || '').toUpperCase();
          if (
            !actionType.startsWith('MANUAL_BARRIER_') &&
            (
              actionType.includes('MISMATCH') ||
              actionType.includes('ALARM') ||
              desc.includes('FACE_MISMATCH') ||
              desc.includes('KHÔNG KHỚP')
            )
          ) {
            onSecurityAlertRef.current?.(row);
          }
          scheduleSilentRefresh();
        },
      )
      .subscribe((status) => {
        const isLive = status === 'SUBSCRIBED';
        realtimeSubscribedRef.current = isLive;
        setRealtimeSubscribed(isLive);
      });

    return () => {
      realtimeSubscribedRef.current = false;
      setRealtimeSubscribed(false);
      supabase.removeChannel(channel);
    };
  }, [scheduleSilentRefresh]);

  const refresh = useCallback(() => {
    loadGateState({ silent: false });
  }, [loadGateState]);

  const refreshSignedUrls = useCallback(() => {
    loadGateState({ silent: true });
  }, [loadGateState]);

  return {
    gateState,
    loading,
    isRefreshing,
    error,
    apiStatus,
    apiStatusDetail,
    realtimeSubscribed,
    refresh,
    refreshSignedUrls,
  };
}
