

import { useState, useEffect, useRef } from 'react';
import { useOTA } from '../context/OTAContext';
import { getOtaDeviceStatus } from '../services/api';

const STATUS_CONFIG = {
  idle:        { label: 'Chờ',            color: '#64748b', icon: '◻', glow: false },
  downloading: { label: 'Đang tải xuống', color: '#06b6d4', icon: '↓', glow: true },
  verifying:   { label: 'Đang xác minh',  color: '#a78bfa', icon: '✦', glow: true },
  flashing:    { label: 'Đang ghi flash', color: '#f59e0b', icon: '⚡', glow: true },
  success:     { label: 'Thành công',     color: '#10b981', icon: '✓', glow: false },
  error:       { label: 'Lỗi',           color: '#ef4444', icon: '✗', glow: false },
};

const ERROR_LABELS = {
  HASH_MISMATCH:      'Hash không khớp — firmware bị hỏng',
  SIGNATURE_INVALID:  'Chữ ký số không hợp lệ',
  DECRYPT_FAIL:       'Giải mã thất bại — sai khóa?',
  DOWNLOAD_FAIL:      'Tải firmware thất bại — kiểm tra mạng',
  FLASH_FAIL:         'Ghi vào flash thất bại',
  TIMEOUT:            'Hết thời gian chờ',
  OUT_OF_MEMORY:      'Thiếu bộ nhớ trên thiết bị',
  VERSION_MISMATCH:   'Phiên bản không khớp',
};

export default function OtaDeviceStatus() {
  const { state } = useOTA();
  const { deviceMac, devices, status: pipelineStatus } = state;

  const [otaStatus, setOtaStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const intervalRef = useRef(null);

  const mac = deviceMac || devices[0]?.mac;

  const fetchStatus = async () => {
    if (!mac) return;
    try {
      setLoading(true);
      const data = await getOtaDeviceStatus(mac);
      setOtaStatus(data.ota_status);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Auto-refresh every 5s when pipeline is running or device is actively updating
  useEffect(() => {
    fetchStatus();

    const isActive = pipelineStatus === 'running' ||
      (otaStatus && ['downloading', 'verifying', 'flashing'].includes(otaStatus.status));

    if (isActive) {
      intervalRef.current = setInterval(fetchStatus, 5000);
    }

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [mac, pipelineStatus]);

  // Also refresh when pipeline completes
  useEffect(() => {
    if (pipelineStatus === 'success' || pipelineStatus === 'error') {
      // Wait a moment for ESP32 to update RTDB
      const timer = setTimeout(fetchStatus, 3000);
      return () => clearTimeout(timer);
    }
  }, [pipelineStatus]);

  if (!mac) return null;

  const cfg = STATUS_CONFIG[otaStatus?.status] || STATUS_CONFIG.idle;
  const device = devices.find(d => d.mac === mac);
  const hasError = otaStatus?.status === 'error';
  const errorLabel = ERROR_LABELS[otaStatus?.error_code] || otaStatus?.error_message;

  return (
    <div className="border-t border-slate-800/40 pt-5 mt-2">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <div className="w-1.5 h-5 bg-emerald-500 rounded-full" style={{ boxShadow: '0 0 8px #10b981' }} />
          <span className="text-xs font-bold tracking-widest text-slate-400">
            TRẠNG THÁI OTA THIẾT BỊ
          </span>
        </div>
        <button
          onClick={fetchStatus}
          disabled={loading}
          className="text-xs text-cyan-400 hover:text-cyan-300 transition-colors flex items-center gap-1 disabled:opacity-50 px-2.5 py-1 rounded-lg hover:bg-cyan-950/30"
        >
          <svg viewBox="0 0 24 24" className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M4 4v5h5M20 20v-5h-5M20.49 9A9 9 0 005.64 5.64L4 4m16 16l-1.64-1.64A9 9 0 014.51 15" />
          </svg>
          {loading ? '...' : 'Cập nhật'}
        </button>
      </div>

      {error && (
        <div className="result-card border border-red-700/40 p-3 text-xs mb-3" style={{ background: 'rgba(239,68,68,0.05)' }}>
          <span className="text-red-400">⚠ {error}</span>
        </div>
      )}

      {otaStatus ? (
        <div className="card-block p-4 space-y-3">
          {/* Status header */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center text-lg ${cfg.glow ? 'animate-pulse' : ''}`}
                style={{
                  background: `${cfg.color}15`,
                  border: `1px solid ${cfg.color}30`,
                  boxShadow: cfg.glow ? `0 0 12px ${cfg.color}30` : 'none',
                }}
              >
                <span style={{ color: cfg.color }}>{cfg.icon}</span>
              </div>
              <div>
                <div className="text-sm font-bold" style={{ color: cfg.color, fontFamily: 'Syne, sans-serif' }}>
                  {cfg.label}
                </div>
                <div className="text-xs text-slate-600 font-mono">
                  {device?.label || mac}
                </div>
              </div>
            </div>

            {/* Version info */}
            <div className="text-right text-xs font-mono">
              {otaStatus.current_version != null && (
                <div className="text-slate-500">
                  v{otaStatus.current_version}
                  {otaStatus.target_version != null && (
                    <span className="text-cyan-400"> → v{otaStatus.target_version}</span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Progress bar (shown during active updates) */}
          {otaStatus.progress != null && otaStatus.progress > 0 && otaStatus.status !== 'idle' && (
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-slate-500">Tiến trình</span>
                <span className="font-mono font-bold" style={{ color: cfg.color }}>{otaStatus.progress}%</span>
              </div>
              <div className="w-full h-2 rounded-full overflow-hidden" style={{ background: 'rgba(30,41,59,0.6)' }}>
                <div
                  className="h-full rounded-full transition-all duration-500 ease-out"
                  style={{
                    width: `${otaStatus.progress}%`,
                    background: `linear-gradient(90deg, ${cfg.color}80, ${cfg.color})`,
                    boxShadow: `0 0 8px ${cfg.color}60`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Error details */}
          {hasError && (
            <div className="result-card border border-red-700/30 p-3.5" style={{ background: 'rgba(239,68,68,0.05)' }}>
              <div className="flex items-start gap-2.5">
                <div className="w-6 h-6 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5"
                  style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.2)' }}
                >
                  <span className="text-red-400 text-xs">✗</span>
                </div>
                <div>
                  {otaStatus.error_code && (
                    <div className="text-red-400 text-xs font-bold font-mono mb-1">
                      {otaStatus.error_code}
                    </div>
                  )}
                  <div className="text-red-300/80 text-xs">
                    {errorLabel || 'Lỗi không xác định'}
                  </div>
                  {otaStatus.error_message && otaStatus.error_message !== errorLabel && (
                    <div className="text-slate-500 text-xs mt-1 font-mono break-all">
                      {otaStatus.error_message}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Timestamp */}
          {otaStatus.timestamp && (
            <div className="text-xs text-slate-600 font-mono pt-1">
              Cập nhật: {new Date(otaStatus.timestamp).toLocaleString('vi-VN')}
            </div>
          )}
        </div>
      ) : (
        <div className="card-block p-4 text-center">
          <div className="text-slate-600 text-xs">
            Chưa có dữ liệu OTA từ thiết bị.
          </div>
          <div className="text-slate-700 text-xs mt-1">
            ESP32 sẽ ghi trạng thái OTA vào Firebase RTDB.
          </div>
        </div>
      )}
    </div>
  );
}
