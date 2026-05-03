import { createContext, useContext, useReducer, useRef, useCallback, useEffect } from 'react';
import { getDevices, uploadFirmwareSSE, checkOtaStatus, getOtaDeviceStatus } from '../services/api';

export function formatBytes(n) {
  if (!n) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function ts() {
  return new Date().toISOString().replace('T', ' ').slice(0, 23);
}

const OTA_STATUS_LABELS = {
  idle: 'Thiết bị đang chờ OTA',
  downloading: 'Thiết bị đang tải firmware',
  verifying: 'Thiết bị đang xác minh firmware',
  flashing: 'Thiết bị đang ghi flash',
  success: 'Thiết bị đã cập nhật thành công',
  error: 'Thiết bị báo lỗi OTA',
};

const initialState = {
  activeTab: 'pipeline',

  firmware: null,
  version: '',
  deviceMac: '',
  passcode: '',
  errors: {},

  devices: [],
  devLoading: true,
  devError: null,
  devRetrying: false,

  status: 'idle',
  logs: [],
  result: null,

  showConfirm: false,

  checkMac: '',
  checkVer: '',
  checkResult: null,
  checking: false,

  toasts: [],
};

function otaReducer(state, action) {
  switch (action.type) {
    case 'SET_TAB':
      return { ...state, activeTab: action.payload };

    case 'SET_FIRMWARE':
      return { ...state, firmware: action.payload, errors: { ...state.errors, firmware: null } };
    case 'SET_VERSION':
      return { ...state, version: action.payload, errors: { ...state.errors, version: null } };
    case 'SET_DEVICE_MAC':
      return { ...state, deviceMac: action.payload, errors: { ...state.errors, deviceMac: null } };
    case 'SET_PASSCODE':
      return { ...state, passcode: action.payload, errors: { ...state.errors, passcode: null } };
    case 'SET_ERRORS':
      return { ...state, errors: action.payload };

    case 'SET_DEVICES':
      return { ...state, devices: action.payload, devLoading: false, devError: null, devRetrying: false };
    case 'SET_DEV_LOADING':
      return { ...state, devLoading: action.payload };
    case 'SET_DEV_ERROR':
      return { ...state, devError: action.payload, devLoading: false };
    case 'SET_DEV_RETRYING':
      return { ...state, devRetrying: action.payload, devLoading: true, devError: null };

    case 'SET_STATUS':
      return { ...state, status: action.payload };
    case 'ADD_LOG':
      return { ...state, logs: [...state.logs, action.payload] };
    case 'ADD_LOGS':
      return { ...state, logs: [...state.logs, ...action.payload] };
    case 'CLEAR_PIPELINE':
      return { ...state, logs: [], status: 'idle', result: null };
    case 'SET_RESULT':
      return { ...state, result: action.payload };

    case 'SHOW_CONFIRM':
      return { ...state, showConfirm: true };
    case 'HIDE_CONFIRM':
      return { ...state, showConfirm: false };

    case 'SET_CHECK_MAC':
      return { ...state, checkMac: action.payload };
    case 'SET_CHECK_VER':
      return { ...state, checkVer: action.payload };
    case 'SET_CHECK_RESULT':
      return { ...state, checkResult: action.payload, checking: false };
    case 'SET_CHECKING':
      return { ...state, checking: action.payload };

    case 'ADD_TOAST':
      return { ...state, toasts: [...state.toasts, { id: Date.now(), ...action.payload }] };
    case 'REMOVE_TOAST':
      return { ...state, toasts: state.toasts.filter(t => t.id !== action.payload) };

    default:
      return state;
  }
}

const OTAContext = createContext(null);

export function OTAProvider({ children }) {
  const [state, dispatch] = useReducer(otaReducer, initialState);
  const abortRef = useRef(null);
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef(null);
  const otaMonitorRef = useRef({
    timer: null,
    mac: null,
    startedAt: 0,
    lastStatus: null,
    lastProgressBucket: null,
    missingCount: 0,
  });

  const addLog = useCallback((tag, text, level = 'info') => {
    dispatch({ type: 'ADD_LOG', payload: { tag, text, level } });
  }, []);

  const addToast = useCallback((message, variant = 'info') => {
    dispatch({ type: 'ADD_TOAST', payload: { message, variant } });
  }, []);

  const stopOtaMonitor = useCallback((reason = null) => {
    const m = otaMonitorRef.current;
    if (m.timer) clearInterval(m.timer);
    otaMonitorRef.current = {
      timer: null,
      mac: null,
      startedAt: 0,
      lastStatus: null,
      lastProgressBucket: null,
      missingCount: 0,
    };
    if (reason) addLog('OTA', reason, 'warn');
  }, [addLog]);

  const pollOtaProgress = useCallback(async (mac) => {
    const m = otaMonitorRef.current;
    if (!mac) return;

    if (Date.now() - m.startedAt > 15 * 60 * 1000) {
      stopOtaMonitor('Dừng theo dõi OTA sau 15 phút (timeout).');
      return;
    }

    try {
      const data = await getOtaDeviceStatus(mac);
      const ota = data?.ota_status;

      if (!ota) {
        if (m.missingCount === 0) addLog('OTA', `Chưa có trạng thái OTA từ thiết bị ${mac}.`);
        m.missingCount += 1;
        return;
      }

      m.missingCount = 0;
      const status = ota.status || 'idle';
      const progress = Number.isFinite(ota.progress) ? ota.progress : null;
      const progressBucket = progress == null ? null : Math.floor(progress / 5) * 5;

      if (status !== m.lastStatus) {
        const level = status === 'error' ? 'error' : status === 'success' ? 'success' : 'info';
        const label = OTA_STATUS_LABELS[status] || `Trạng thái: ${status}`;
        const verPart =
          ota.current_version != null || ota.target_version != null
            ? ` (v${ota.current_version ?? '?'} -> v${ota.target_version ?? '?'})`
            : '';
        addLog('OTA', `${label}${verPart}`, level);
        m.lastStatus = status;
      }

      if (progressBucket != null && progressBucket !== m.lastProgressBucket && status !== 'idle') {
        const clipped = Math.max(0, Math.min(100, progressBucket));
        addLog('OTA', `Tiến trình OTA: ${clipped}%`);
        m.lastProgressBucket = progressBucket;
      }

      if (status === 'success') {
        stopOtaMonitor();
      } else if (status === 'error') {
        const detail = ota.error_code || ota.error_message || 'Unknown OTA error';
        addLog('OTA', `Lỗi OTA: ${detail}`, 'error');
        stopOtaMonitor();
      }
    } catch (err) {
      addLog('OTA', `Không thể đọc trạng thái OTA: ${err.message}`, 'warn');
    }
  }, [addLog, stopOtaMonitor]);

  const startOtaMonitor = useCallback((mac) => {
    if (!mac) return;
    stopOtaMonitor();
    otaMonitorRef.current.mac = mac;
    otaMonitorRef.current.startedAt = Date.now();
    addLog('OTA', `Bắt đầu theo dõi tiến trình OTA cho ${mac}...`);
    const tick = () => pollOtaProgress(mac);
    tick();
    otaMonitorRef.current.timer = setInterval(tick, 3000);
  }, [addLog, pollOtaProgress, stopOtaMonitor]);

  const fetchDevices = useCallback(async (isRetry = false) => {
    if (!isRetry) {
      retryCountRef.current = 0;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    }
    dispatch({ type: isRetry ? 'SET_DEV_RETRYING' : 'SET_DEV_LOADING', payload: true });
    try {
      const data = await getDevices();
      retryCountRef.current = 0;
      dispatch({ type: 'SET_DEVICES', payload: data.devices || [] });
    } catch (err) {
      const MAX_RETRIES = 5;
      const attempt = retryCountRef.current;
      if (attempt < MAX_RETRIES) {
        const delay = Math.min(2000 * Math.pow(2, attempt), 30000);
        retryCountRef.current += 1;
        dispatch({ type: 'SET_DEV_ERROR', payload: `Đang thử lại... (${attempt + 1}/${MAX_RETRIES}) - ${err.message}` });
        retryTimerRef.current = setTimeout(() => fetchDevices(true), delay);
      } else {
        dispatch({ type: 'SET_DEV_ERROR', payload: err.message });
      }
    }
  }, []);

  useEffect(() => {
    fetchDevices();
    return () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (otaMonitorRef.current.timer) clearInterval(otaMonitorRef.current.timer);
    };
  }, [fetchDevices]);

  const validate = useCallback(() => {
    const e = {};
    if (!state.firmware) e.firmware = 'Vui lòng chọn tệp firmware';
    if (!state.version || isNaN(parseInt(state.version, 10)) || parseInt(state.version, 10) < 1) {
      e.version = 'Nhập phiên bản hợp lệ (>= 1)';
    }
    if (!state.deviceMac) e.deviceMac = 'Vui lòng chọn thiết bị đích';
    if (!state.passcode) e.passcode = 'Vui lòng nhập mật khẩu quản trị';
    dispatch({ type: 'SET_ERRORS', payload: e });
    return !Object.keys(e).length;
  }, [state.firmware, state.version, state.deviceMac, state.passcode]);

  const handleConfirmRelease = useCallback(async () => {
    dispatch({ type: 'HIDE_CONFIRM' });
    dispatch({ type: 'SET_STATUS', payload: 'running' });
    dispatch({ type: 'SET_RESULT', payload: null });
    dispatch({ type: 'CLEAR_PIPELINE' });
    dispatch({ type: 'SET_STATUS', payload: 'running' });

    addLog('BAT_DAU', 'BẮT ĐẦU QUY TRÌNH OTA SECURE');
    addLog('BAT_DAU', `Firmware: ${state.firmware.name} (${formatBytes(state.firmware.size)})`);
    addLog('BAT_DAU', `Phiên bản: v${state.version} -> Thiết bị: ${state.deviceMac}`);

    startOtaMonitor(state.deviceMac);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const formData = new FormData();
      formData.append('firmware', state.firmware);
      formData.append('version', state.version);
      formData.append('deviceMac', state.deviceMac);
      formData.append('adminPasscode', state.passcode);

      await uploadFirmwareSSE(formData, (event) => {
        if (event.type === 'log') {
          addLog(event.payload.tag, event.payload.text, event.payload.level || 'info');
        } else if (event.type === 'done') {
          if (event.payload.success) {
            addLog('HOAN_TAT', 'GÓI OTA ĐÃ PHÁT HÀNH THÀNH CÔNG', 'success');
            addLog('HOAN_TAT', `Mã băm: ${event.payload.firmware_hash}`, 'success');
            addLog('HOAN_TAT', `Kích thước: ${formatBytes(event.payload.package_size_bytes)}`, 'success');
            addLog('HOAN_TAT', `Đường dẫn: ${event.payload.storage_path}`, 'success');
            addLog('OTA', 'Đã phát hành gói OTA. Đang chờ thiết bị tải và cập nhật...');
            dispatch({ type: 'SET_RESULT', payload: event.payload });
            dispatch({ type: 'SET_STATUS', payload: 'success' });
            addToast('Gói OTA đã phát hành thành công!', 'success');
          } else {
            addLog('LOI', `Quy trình bị hủy: ${event.payload.error}`, 'error');
            dispatch({ type: 'SET_STATUS', payload: 'error' });
            addToast(`Quy trình thất bại: ${event.payload.error}`, 'error');
            stopOtaMonitor('Dừng theo dõi OTA do pipeline thất bại.');
          }
        }
      }, controller.signal);
    } catch (err) {
      if (err.name === 'AbortError') {
        addLog('CANH_BAO', 'Quy trình đã bị hủy bởi người dùng', 'warn');
        dispatch({ type: 'SET_STATUS', payload: 'error' });
        addToast('Quy trình đã bị hủy', 'warn');
        stopOtaMonitor('Dừng theo dõi OTA do người dùng hủy.');
      } else {
        addLog('LOI', `Lỗi mạng: ${err.message}`, 'error');
        addLog('LOI', 'Máy chủ có đang chạy không?', 'error');
        dispatch({ type: 'SET_STATUS', payload: 'error' });
        addToast(`Lỗi mạng: ${err.message}`, 'error');
        stopOtaMonitor('Dừng theo dõi OTA do lỗi mạng/pipeline.');
      }
    } finally {
      abortRef.current = null;
    }
  }, [state.firmware, state.version, state.deviceMac, state.passcode, addLog, addToast, startOtaMonitor, stopOtaMonitor]);

  const abortPipeline = useCallback(() => {
    if (abortRef.current) abortRef.current.abort();
    stopOtaMonitor('Dừng theo dõi OTA do pipeline bị hủy.');
  }, [stopOtaMonitor]);

  const handleOtaCheck = useCallback(async () => {
    if (!state.checkMac || !state.checkVer) return;
    dispatch({ type: 'SET_CHECKING', payload: true });
    dispatch({ type: 'SET_CHECK_RESULT', payload: null });
    dispatch({ type: 'SET_CHECKING', payload: true });
    try {
      const result = await checkOtaStatus(state.checkMac, state.checkVer);
      dispatch({ type: 'SET_CHECK_RESULT', payload: result });
    } catch (err) {
      dispatch({ type: 'SET_CHECK_RESULT', payload: { ok: false, data: { error: err.message }, retry: true } });
    }
  }, [state.checkMac, state.checkVer]);

  const value = {
    state,
    dispatch,
    fetchDevices,
    validate,
    handleConfirmRelease,
    handleOtaCheck,
    abortPipeline,
    addToast,
  };

  return <OTAContext.Provider value={value}>{children}</OTAContext.Provider>;
}

export function useOTA() {
  const ctx = useContext(OTAContext);
  if (!ctx) throw new Error('useOTA must be used within <OTAProvider>');
  return ctx;
}
