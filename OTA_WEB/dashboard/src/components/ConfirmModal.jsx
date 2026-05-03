
import { useOTA, formatBytes } from '../context/OTAContext';

export default function ConfirmModal() {
  const { state, dispatch, handleConfirmRelease } = useOTA();
  const { firmware, version, deviceMac, devices } = state;
  const device = devices.find(d => d.mac === deviceMac);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center modal-overlay">
      <div className="modal-content border border-yellow-700/40 max-w-md w-full mx-4 p-6"
        style={{ background: '#0f172a' }}
      >
        {/* Tiêu đề */}
        <div className="flex items-start gap-3 mb-5">
          <div
            className="w-11 h-11 rounded-xl border border-yellow-600/40 flex items-center justify-center flex-shrink-0"
            style={{ background: 'rgba(234,179,8,0.06)', boxShadow: '0 0 16px rgba(234,179,8,0.08)' }}
          >
            <svg viewBox="0 0 24 24" className="w-5 h-5 text-yellow-400" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
            </svg>
          </div>
          <div>
            <div className="text-yellow-300 font-bold text-sm mb-1" style={{ fontFamily: 'Syne, sans-serif' }}>
              XÁC NHẬN PHÁT HÀNH FIRMWARE
            </div>
            <div className="text-slate-400 text-xs">Hành động này không thể hoàn tác.</div>
          </div>
        </div>

        {/* Chi tiết */}
        <div className="card-block p-4 mb-5 space-y-2.5 text-xs font-mono">
          {[
            ['Tệp tin', firmware?.name],
            ['Kích thước', formatBytes(firmware?.size)],
            ['Phiên bản', `v${version}`],
            ['Địa chỉ MAC', device?.mac],
            ['Nhãn', device?.label],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <span className="text-slate-500">{k}</span>
              <span className={k === 'Phiên bản' || k === 'Địa chỉ MAC' ? 'text-cyan-300 font-bold' : 'text-slate-300'}>
                {v}
              </span>
            </div>
          ))}
        </div>

        {/* Nút hành động */}
        <div className="flex gap-3">
          <button
            onClick={() => dispatch({ type: 'HIDE_CONFIRM' })}
            className="flex-1 py-3 rounded-xl text-xs font-bold tracking-widest border border-slate-700/60 text-slate-400 hover:text-slate-200 hover:border-slate-500 transition-all hover:bg-slate-800/30"
          >
            HỦY BỎ
          </button>
          <button
            onClick={handleConfirmRelease}
            className="flex-1 py-3 rounded-xl text-xs font-bold tracking-widest transition-all text-slate-900 hover:brightness-110 active:scale-95"
            style={{
              background: 'linear-gradient(135deg,#f59e0b,#d97706)',
              boxShadow: '0 4px 20px rgba(245,158,11,0.25), 0 0 1px rgba(245,158,11,0.8)',
            }}
          >
            ⚡ XÁC NHẬN PHÁT HÀNH
          </button>
        </div>
      </div>
    </div>
  );
}
