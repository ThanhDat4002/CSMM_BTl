import { useRef, useEffect } from 'react';
import { useOTA } from '../context/OTAContext';
import LogLine from './LogLine';

export default function TerminalDashboard() {
  const { state, dispatch, abortPipeline } = useOTA();
  const { logs, status } = state;
  const terminalRef = useRef(null);

  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
  }, [logs]);

  return (
    <div className="flex flex-col h-full">
      <div
        className="px-6 py-3.5 border-b border-cyan-900/15 flex items-center justify-between flex-shrink-0"
        style={{ background: 'rgba(8,15,26,0.6)', backdropFilter: 'blur(8px)' }}
      >
        <div className="flex items-center gap-3">
          <div className="flex gap-2">
            {[
              ['bg-red-500', '0 0 6px rgba(239,68,68,0.4)'],
              ['bg-yellow-500', '0 0 6px rgba(245,158,11,0.4)'],
              ['bg-green-500', '0 0 6px rgba(16,185,129,0.4)'],
            ].map(([bg, shadow], i) => (
              <div key={i} className={`w-3 h-3 rounded-full ${bg}`} style={{ boxShadow: shadow }} />
            ))}
          </div>
          <span className="text-xs text-slate-500 tracking-wider font-mono">
            nhat_ky_ota_pipeline.log
          </span>
        </div>

        <div className="flex items-center gap-3">
          {logs.length > 0 && <span className="text-xs text-slate-600">{logs.length} dong</span>}
          {status === 'running' && (
            <button
              onClick={abortPipeline}
              className="text-xs text-red-400 hover:text-red-300 transition-colors font-bold tracking-wider px-2.5 py-1 rounded-lg hover:bg-red-950/30"
            >
              HUY
            </button>
          )}
          <button
            onClick={() => dispatch({ type: 'CLEAR_PIPELINE' })}
            className="text-xs text-slate-600 hover:text-slate-400 transition-colors px-2.5 py-1 rounded-lg hover:bg-slate-800/50"
          >
            xoa
          </button>
        </div>
      </div>

      <div
        ref={terminalRef}
        className="flex-1 p-5 overflow-y-auto"
        style={{ fontFamily: 'JetBrains Mono, monospace' }}
      >
        {logs.length === 0 ? (
          <div className="text-slate-700 text-xs mt-4 select-none">
            <div>BANG DIEU KHIEN OTA PIPELINE</div>
            <div>Dang cho khoi tao pipeline...</div>
            <div />
            <div>SHA256 {'->'} ECDSA {'->'} AES-CTR {'->'} ECIES {'->'} Firebase</div>
            <div />
            <div>Terminal dong bo thoi gian thuc qua SSE stream.</div>

            <div className="mt-4 flex items-center gap-1 text-cyan-900">
              <span>$</span>
              <span className="cursor-blink">|</span>
            </div>
          </div>
        ) : (
          <div className="space-y-0.5">
            {logs.map((line, i) => (
              <LogLine key={i} line={line} index={i} />
            ))}
            {status === 'running' && (
              <div className="text-cyan-800 text-xs mt-2 flex items-center gap-1">
                <span>$</span>
                <span className="cursor-blink">|</span>
              </div>
            )}
            {status === 'success' && (
              <div
                className="result-card mt-4 border border-emerald-800/40 p-4 text-xs font-mono"
                style={{ background: 'rgba(16,185,129,0.04)' }}
              >
                <div className="text-emerald-400">THIET BI DA CAP NHAT THANH CONG</div>
              </div>
            )}
            {status === 'error' && (
              <div
                className="result-card mt-4 border border-red-800/40 p-4 text-xs font-mono"
                style={{ background: 'rgba(239,68,68,0.04)' }}
              >
                <div className="text-red-400">PIPELINE BI HUY - KIEM TRA LOI BEN TREN</div>
              </div>
            )}
          </div>
        )}
      </div>

      <div
        className="border-t border-cyan-900/10 px-5 py-3.5 grid grid-cols-3 gap-4 flex-shrink-0"
        style={{ background: 'rgba(8,15,26,0.5)', backdropFilter: 'blur(4px)' }}
      >
        {[
          ['MA HOA', 'AES-256-CTR', '#10b981'],
          ['CHU KY', 'ECDSA-P256', '#06b6d4'],
          ['BOC KHOA', 'ECIES+HKDF', '#a78bfa'],
        ].map(([l, v, c]) => (
          <div key={l} className="text-center">
            <div className="text-xs text-slate-600 tracking-widest mb-1">{l}</div>
            <div className="text-xs font-bold font-mono" style={{ color: c, textShadow: `0 0 8px ${c}40` }}>{v}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
