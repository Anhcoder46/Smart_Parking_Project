import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { checkApiHealth, extractApiError, fetchActivityLogs } from '../services/api.js';
import { supabase } from '../services/supabase.js';
import { getTimePresetRange, vnDateTimeInputToIso } from '../utils/dateTime.js';

const VALID_DIRECTIONS = new Set(['all', 'in', 'out']);
const VALID_STATUSES = new Set(['all', 'valid', 'alert']);
const VALID_LIMITS = new Set([10, 20, 50]);
const VALID_PRESETS = new Set(['', 'today', '24h', '7d']);

function parseInitialStateFromUrl() {
  if (typeof window === 'undefined') {
    return {
      plate: '',
      from: '',
      to: '',
      direction: 'all',
      status: 'all',
      page: 1,
      limit: 20,
      preset: '',
    };
  }

  const params = new URLSearchParams(window.location.search);
  const plate = (params.get('plate') || '').trim();
  const from = (params.get('from') || '').trim();
  const to = (params.get('to') || '').trim();
  const direction = VALID_DIRECTIONS.has(params.get('direction')) ? params.get('direction') : 'all';
  const status = VALID_STATUSES.has(params.get('status')) ? params.get('status') : 'all';
  const parsedPage = Number.parseInt(params.get('page') || '1', 10);
  const page = Number.isSafeInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const parsedLimit = Number.parseInt(params.get('limit') || '20', 10);
  const limit = VALID_LIMITS.has(parsedLimit) ? parsedLimit : 20;
  const preset = VALID_PRESETS.has(params.get('preset')) ? params.get('preset') : '';

  return { plate, from, to, direction, status, page, limit, preset };
}

export function useActivityLogs() {
  const initial = useMemo(() => parseInitialStateFromUrl(), []);

  const [plateInput, setPlateInput] = useState(initial.plate);
  const [debouncedPlate, setDebouncedPlate] = useState(initial.plate);
  const [fromInput, setFromInput] = useState(initial.from);
  const [toInput, setToInput] = useState(initial.to);
  const [direction, setDirection] = useState(initial.direction);
  const [status, setStatus] = useState(initial.status);
  const [page, setPage] = useState(initial.page);
  const [limit, setLimit] = useState(initial.limit);
  const [activePreset, setActivePreset] = useState(initial.preset);

  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({
    page: initial.page,
    limit: initial.limit,
    total: 0,
    totalPages: 0,
  });
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [pendingNewCount, setPendingNewCount] = useState(0);
  const [apiStatus, setApiStatus] = useState('checking'); // 'checking' | 'connected' | 'disconnected'
  const [apiStatusDetail, setApiStatusDetail] = useState('Đang kiểm tra kết nối máy chủ API…');

  const abortControllerRef = useRef(null);
  const inFlightRef = useRef(false);
  const reloadTickRef = useRef(0);
  const [reloadTick, setReloadTick] = useState(0);

  // Debounce plate search by 350ms
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const normalized = plateInput.trim().toUpperCase();
      setDebouncedPlate((prev) => {
        if (prev !== normalized) {
          setPage(1);
        }
        return normalized;
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [plateInput]);

  // Validate date range immediately on UI
  const dateRangeError = useMemo(() => {
    if (!fromInput || !toInput) return '';
    const fromIso = vnDateTimeInputToIso(fromInput);
    const toIso = vnDateTimeInputToIso(toInput);
    if (!fromIso || !toIso) return 'Định dạng thời gian không hợp lệ.';
    if (Date.parse(fromIso) > Date.parse(toIso)) {
      return 'Thời gian bắt đầu phải nhỏ hơn hoặc bằng thời gian kết thúc.';
    }
    return '';
  }, [fromInput, toInput]);

  // Sync filters and pagination to URL query string
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    params.set('view', 'activity');

    if (plateInput.trim()) params.set('plate', plateInput.trim().toUpperCase());
    else params.delete('plate');

    if (fromInput) params.set('from', fromInput);
    else params.delete('from');

    if (toInput) params.set('to', toInput);
    else params.delete('to');

    if (direction !== 'all') params.set('direction', direction);
    else params.delete('direction');

    if (status !== 'all') params.set('status', status);
    else params.delete('status');

    if (page > 1) params.set('page', String(page));
    else params.delete('page');

    if (limit !== 20) params.set('limit', String(limit));
    else params.delete('limit');

    if (activePreset) params.set('preset', activePreset);
    else params.delete('preset');

    const nextQuery = params.toString();
    const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', nextUrl);
  }, [plateInput, fromInput, toInput, direction, status, page, limit, activePreset]);

  // Health check monitor every 30s when tab is visible
  const verifyApiHealth = useCallback(async (signal) => {
    try {
      const data = await checkApiHealth({ signal });
      if (data?.ok) {
        setApiStatus('connected');
        setApiStatusDetail('Máy chủ API đang hoạt động bình thường');
      } else {
        setApiStatus('disconnected');
        setApiStatusDetail('Máy chủ API phản hồi trạng thái bất thường');
      }
    } catch (healthErr) {
      const parsed = extractApiError(healthErr);
      if (!parsed) return;
      setApiStatus('disconnected');
      setApiStatusDetail(parsed.message);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    verifyApiHealth(controller.signal);

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        verifyApiHealth();
      }
    }, 30000);

    return () => {
      controller.abort();
      window.clearInterval(intervalId);
    };
  }, [verifyApiHealth]);

  // Fetch activity logs whenever query state changes
  useEffect(() => {
    if (dateRangeError) {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      setLoading(false);
      setIsRefreshing(false);
      return undefined;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    inFlightRef.current = true;
    setLoading(true);
    setError(null);

    const queryParams = {
      page,
      limit,
    };
    if (debouncedPlate) queryParams.plate = debouncedPlate;
    if (fromInput) {
      const isoFrom = vnDateTimeInputToIso(fromInput);
      if (isoFrom) queryParams.from = isoFrom;
    }
    if (toInput) {
      const isoTo = vnDateTimeInputToIso(toInput);
      if (isoTo) queryParams.to = isoTo;
    }
    if (direction !== 'all') queryParams.direction = direction;
    if (status !== 'all') queryParams.status = status;

    fetchActivityLogs(queryParams, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        const nextItems = Array.isArray(data?.items) ? data.items : [];
        const nextPagination = data?.pagination || {
          page,
          limit,
          total: nextItems.length,
          totalPages: nextItems.length ? 1 : 0,
        };

        setItems(nextItems);
        setPagination(nextPagination);
        setError(null);
        setPendingNewCount(0);
        setApiStatus('connected');
        setApiStatusDetail('Máy chủ API đang hoạt động bình thường');

        if (nextPagination.totalPages > 0 && page > nextPagination.totalPages) {
          setPage(nextPagination.totalPages);
        }
      })
      .catch((fetchErr) => {
        if (controller.signal.aborted) return;
        const parsed = extractApiError(fetchErr);
        if (!parsed) return;
        setError(parsed);
        if (parsed.code === 'NETWORK_ERROR' || parsed.code === 'SERVER_ERROR') {
          setApiStatus('disconnected');
          setApiStatusDetail(parsed.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          inFlightRef.current = false;
          setLoading(false);
          setIsRefreshing(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [debouncedPlate, fromInput, toInput, direction, status, page, limit, dateRangeError, reloadTick]);

  // Supabase Realtime listener for new parking/system events
  useEffect(() => {
    if (!supabase) return undefined;

    const handleInsert = () => {
      setPendingNewCount((count) => count + 1);
    };

    const channel = supabase
      .channel('activity-logs-live-feed')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'parking_logs' }, handleInsert)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'system_logs' }, handleInsert)
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const hasActiveFilters = Boolean(
    plateInput.trim() ||
      fromInput ||
      toInput ||
      direction !== 'all' ||
      status !== 'all' ||
      activePreset,
  );

  const updatePlate = useCallback((value) => {
    setPlateInput(value);
  }, []);

  const updateFrom = useCallback((value) => {
    setActivePreset('');
    setFromInput(value);
    setPage(1);
  }, []);

  const updateTo = useCallback((value) => {
    setActivePreset('');
    setToInput(value);
    setPage(1);
  }, []);

  const applyTimePreset = useCallback((presetKey) => {
    setActivePreset((prev) => {
      if (prev === presetKey) {
        setFromInput('');
        setToInput('');
        setPage(1);
        return '';
      }
      const { from, to } = getTimePresetRange(presetKey);
      setFromInput(from);
      setToInput(to);
      setPage(1);
      return presetKey;
    });
  }, []);

  const updateQuickFilter = useCallback((filterKey) => {
    if (filterKey === 'all') {
      setDirection('all');
      setStatus('all');
    } else if (filterKey === 'in') {
      setDirection('in');
      setStatus('all');
    } else if (filterKey === 'out') {
      setDirection('out');
      setStatus('all');
    } else if (filterKey === 'alert') {
      setDirection('all');
      setStatus('alert');
    }
    setPage(1);
  }, []);

  const activeQuickFilter = useMemo(() => {
    if (status === 'alert' && direction === 'all') return 'alert';
    if (direction === 'in' && status === 'all') return 'in';
    if (direction === 'out' && status === 'all') return 'out';
    if (direction === 'all' && status === 'all') return 'all';
    return '';
  }, [direction, status]);

  const clearFilters = useCallback(() => {
    setPlateInput('');
    setDebouncedPlate('');
    setFromInput('');
    setToInput('');
    setDirection('all');
    setStatus('all');
    setActivePreset('');
    setPage(1);
  }, []);

  const refresh = useCallback(() => {
    if (inFlightRef.current || loading || isRefreshing) return;
    setIsRefreshing(true);
    setPendingNewCount(0);
    reloadTickRef.current += 1;
    setReloadTick(reloadTickRef.current);
  }, [loading, isRefreshing]);

  const updateLimit = useCallback((nextLimit) => {
    const parsed = Number(nextLimit);
    if (VALID_LIMITS.has(parsed)) {
      setLimit(parsed);
      setPage(1);
    }
  }, []);

  return {
    items,
    pagination,
    loading,
    isRefreshing,
    error,
    dateRangeError,
    pendingNewCount,
    apiStatus,
    apiStatusDetail,
    hasActiveFilters,
    filters: {
      plate: plateInput,
      from: fromInput,
      to: toInput,
      direction,
      status,
      page,
      limit,
      activePreset,
      activeQuickFilter,
    },
    actions: {
      setPlate: updatePlate,
      setFrom: updateFrom,
      setTo: updateTo,
      applyTimePreset,
      updateQuickFilter,
      clearFilters,
      refresh,
      setPage,
      setLimit: updateLimit,
    },
  };
}
