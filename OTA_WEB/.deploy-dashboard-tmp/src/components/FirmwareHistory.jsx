
import { useState, useEffect } from 'react';
import { useOTA, formatBytes } from '../context/OTAContext';
import { getFirmwareHistory } from '../services/api';

export default function FirmwareHistory() {
  const { state } = useOTA();
  const { devices } = state;

  const [releases, setReleases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [filterMac, setFilterMac] = useState('');

  const fetchHistory = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getFirmwareHistory(filterMac || undefined);
      setReleases(data.releases || []);
    } catch (err) {
      setError(err.message);
      setReleases([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchHistory(); }, [filterMac]);

  const formatDate = (ts) => {
    if (!ts) return '—';
    const d = new Date(typeof ts === 'number' ? ts : ts._seconds ? ts._seconds * 1000 : ts);
    return d.toLocaleString('vi-VN', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  };

  return (
    <div className="flex flex-col overflow-y-auto h-full">
      <div className="panel-header flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-1.5 h-5 bg-amber-500 rounded-full" style={{ boxShadow: '0 0 8px #f59e0b' }} />
          <span className="text-xs font-bold tracking-widest text-slate-300">
            LỊCH SỬ PHÁT HÀNH
          </span>
          <span className="text-xs text-slate-600 ml-2">{releases.length} bản phát hành</span>
        </div>
        <button
          onClick={fetchHistory}
          disabled={loading}
          className="text-xs text-cyan-400 hover:text-cyan-300 transition-colors flex items-center gap-1.5 disabled:opacity-50 px-3 py-1.5 rounded-lg hover:bg-cyan-950/30"
        >
          <svg viewBox="0 0 24 24" className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M4 4v5h5M20 20v-5h-5M20.49 9A9 9 0 005.64 5.64L4 4m16 16l-1.64-1.64A9 9 0 014.51 15" />
          </svg>
          Làm mới
        </button>
      </div>

      {/* Bộ lọc */}
      <div className="px-6 py-3.5 border-b border-slate-800/30">
        <select
          value={filterMac}
          onChange={e => setFilterMac(e.target.value)}
          className="input-styled px-4 py-2.5 text-xs font-mono text-cyan-300 outline-none w-full"
        >
          <option value="">Tất cả thiết bị</option>
          {devices.map(d => (
            <option key={d.mac} value={d.mac}>{d.label} · {d.mac}</option>
          ))}
        </select>
      </div>

      <div className="p-6 flex-1">
        {error && (
          <div className="result-card mb-4 border border-red-700/40 p-3.5 text-xs flex items-center justify-between" style={{ background: 'rgba(239,68,68,0.05)' }}>
            <span className="text-red-400">⚠ {error}</span>
            <button onClick={fetchHistory} className="text-cyan-400 hover:text-cyan-300 underline underline-offset-2">Thử lại</button>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="text-center">
              <svg className="animate-spin w-8 h-8 text-amber-600 mx-auto mb-3" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              <span className="text-slate-500 text-xs tracking-widest">ĐANG TẢI LỊCH SỬ...</span>
            </div>
          </div>
        ) : releases.length === 0 ? (
          <div className="text-center py-16">
            <svg viewBox="0 0 24 24" className="w-12 h-12 text-slate-700 mx-auto mb-3" fill="none" stroke="currentColor" strokeWidth="1">
              <path d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <div className="text-slate-500 text-sm mb-1">Chưa có bản phát hành nào</div>
            <div className="text-slate-600 text-xs">Tải firmware qua tab Đường ống để tạo bản phát hành.</div>
          </div>
        ) : (
          <div className="space-y-3">
            {releases.map((release, idx) => (
              <div
                key={release.id || idx}
                className="card-block p-4"
                style={{
                  animation: 'fadeIn 0.2s ease forwards',
                  animationDelay: `${idx * 40}ms`,
                  opacity: 0,
                }}
              >
                <div className="flex items-center justify-between mb-2.5">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="text-xs font-bold px-2.5 py-1 rounded-lg border border-cyan-700/40 text-cyan-300"
                      style={{ background: 'rgba(6,182,212,0.06)' }}
                    >
                      v{release.version}
                    </span>
                    <span className="text-xs font-mono text-slate-400">→ {release.device_mac}</span>
                  </div>
                  <span className="text-xs text-slate-600">{formatDate(release.timestamp)}</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono">
                  <div>
                    <span className="text-slate-600 mr-2">hash:</span>
                    <span className="text-slate-400 break-all">
                      {release.firmware_hash ? release.firmware_hash.slice(0, 24) + '...' : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-600 mr-2">đường dẫn:</span>
                    <span className="text-slate-400 break-all">{release.storage_path || '—'}</span>
                  </div>
                </div>

                {release.algo && (
                  <div className="mt-2.5 pt-2.5 border-t border-slate-800/30">
                    <span className="text-xs text-slate-600">
                      thuật toán: <span className="text-emerald-600">{release.algo}</span>
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
