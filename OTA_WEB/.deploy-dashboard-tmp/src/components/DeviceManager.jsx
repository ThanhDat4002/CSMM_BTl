
import { useOTA } from '../context/OTAContext';

export default function DeviceManager() {
  const { state, fetchDevices } = useOTA();
  const { devices, devLoading, devError } = state;

  return (
    <div className="flex flex-col overflow-y-auto h-full">
      <div className="panel-header flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-1.5 h-5 bg-violet-500 rounded-full" style={{ boxShadow: '0 0 8px #8b5cf6' }} />
          <span className="text-xs font-bold tracking-widest text-slate-300">
            THIẾT BỊ ĐÃ ĐĂNG KÝ
          </span>
          <span className="text-xs text-slate-600 ml-2">{devices.length} thiết bị</span>
        </div>
        <button
          onClick={fetchDevices}
          disabled={devLoading}
          className="text-xs text-cyan-400 hover:text-cyan-300 transition-colors flex items-center gap-1.5 disabled:opacity-50 px-3 py-1.5 rounded-lg hover:bg-cyan-950/30"
        >
          <svg viewBox="0 0 24 24" className={`w-3.5 h-3.5 ${devLoading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M4 4v5h5M20 20v-5h-5M20.49 9A9 9 0 005.64 5.64L4 4m16 16l-1.64-1.64A9 9 0 014.51 15" />
          </svg>
          {devLoading ? 'Đang tải...' : 'Làm mới'}
        </button>
      </div>

      <div className="p-6">
        {devError && (
          <div className="result-card mb-4 border border-red-700/40 p-3.5 text-xs flex items-center justify-between" style={{ background: 'rgba(239,68,68,0.05)' }}>
            <span className="text-red-400">⚠ {devError}</span>
            <button onClick={fetchDevices} className="text-cyan-400 hover:text-cyan-300 underline underline-offset-2">Thử lại</button>
          </div>
        )}

        {devLoading && !devices.length ? (
          <div className="flex items-center justify-center py-16">
            <div className="text-center">
              <svg className="animate-spin w-8 h-8 text-cyan-600 mx-auto mb-3" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              <span className="text-slate-500 text-xs tracking-widest">ĐANG TẢI THIẾT BỊ...</span>
            </div>
          </div>
        ) : devices.length === 0 ? (
          <div className="text-center py-16">
            <svg viewBox="0 0 24 24" className="w-12 h-12 text-slate-700 mx-auto mb-3" fill="none" stroke="currentColor" strokeWidth="1">
              <path d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9V9z" />
            </svg>
            <div className="text-slate-500 text-sm mb-1">Chưa có thiết bị nào được đăng ký</div>
            <div className="text-slate-600 text-xs">Thêm thiết bị trong Firebase Firestore → bộ sưu tập <span className="text-cyan-500 font-mono">devices</span></div>
          </div>
        ) : (
          <div className="space-y-3">
            {devices.map((device, idx) => (
              <div
                key={device.mac}
                className="card-block p-5 group"
                style={{
                  animation: 'fadeIn 0.2s ease forwards',
                  animationDelay: `${idx * 50}ms`,
                  opacity: 0,
                }}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div
                      className="w-11 h-11 rounded-xl border border-slate-700/40 flex items-center justify-center flex-shrink-0 group-hover:border-cyan-800/40 transition-colors"
                      style={{ background: 'rgba(6,182,212,0.04)', boxShadow: '0 0 12px rgba(6,182,212,0.04)' }}
                    >
                      <svg viewBox="0 0 24 24" className="w-5 h-5 text-cyan-600" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <path d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9V9z" />
                      </svg>
                    </div>
                    <div>
                      <div className="text-sm font-bold text-slate-200 mb-0.5" style={{ fontFamily: 'Syne, sans-serif' }}>
                        {device.label}
                      </div>
                      <div className="text-xs font-mono text-cyan-400/80">{device.mac}</div>
                    </div>
                  </div>

                  <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border ${
                    device.hasKey
                      ? 'border-emerald-800/40 text-emerald-400'
                      : 'border-red-800/40 text-red-400'
                  }`} style={{ background: device.hasKey ? 'rgba(16,185,129,0.05)' : 'rgba(239,68,68,0.05)' }}>
                    <div className={`w-2 h-2 rounded-full ${device.hasKey ? 'bg-emerald-400' : 'bg-red-400'}`}
                      style={{ boxShadow: device.hasKey ? '0 0 8px #10b981' : '0 0 8px #ef4444' }}
                    />
                    {device.hasKey ? 'Có khóa ✓' : 'Chưa có khóa'}
                  </div>
                </div>

                <div className="mt-3 pt-3 border-t border-slate-800/40 flex items-center gap-5 text-xs text-slate-500">
                  <div className="flex items-center gap-1.5">
                    <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                    </svg>
                    <span>{device.hasKey ? 'ECDSA P-256' : 'Chưa đăng ký'}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                    <span>{device.hasKey ? 'Sẵn sàng nhận OTA' : 'Không thể nhận OTA'}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
