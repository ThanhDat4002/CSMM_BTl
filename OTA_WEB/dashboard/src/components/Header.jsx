
import Badge from './Badge';
import { useOTA } from '../context/OTAContext';

export default function Header() {
  const { state } = useOTA();

  return (
    <header
      className="border-b border-cyan-900/40 px-6 py-3 flex items-center justify-between flex-shrink-0"
      style={{ background: 'rgba(17,24,39,0.97)', backdropFilter: 'blur(8px)' }}
    >
      <div className="flex items-center gap-3">
        <div className="relative">
          <div
            className="w-8 h-8 rounded border border-cyan-500/50 flex items-center justify-center"
            style={{ background: 'rgba(6,182,212,0.08)' }}
          >
            <svg viewBox="0 0 24 24" className="w-4 h-4 text-cyan-400" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18"/>
            </svg>
          </div>
          <div
            className="absolute -top-0.5 -right-0.5 w-2 h-2 bg-cyan-400 rounded-full"
            style={{ boxShadow: '0 0 6px #06b6d4' }}
          />
        </div>
        <div>
          <div
            className="font-bold text-sm tracking-widest text-cyan-400 glow-cyan-text"
            style={{ fontFamily: 'Syne, sans-serif' }}
          >
            SECURE OTA KMS
          </div>
          <div className="text-xs text-slate-500 tracking-wider">
            HỆ THỐNG QUẢN LÝ KHÓA v2.0
          </div>
        </div>
      </div>

      <div className="flex items-center gap-4 text-xs text-slate-500">
        {[
          ['AES-256-CTR', '#10b981'],
          ['ECDSA-P256', '#06b6d4'],
          ['ECIES', '#a78bfa'],
        ].map(([alg, c]) => (
          <div key={alg} className="hidden sm:flex items-center gap-1.5">
            <div
              className="w-1.5 h-1.5 rounded-full"
              style={{ background: c, boxShadow: `0 0 6px ${c}` }}
            />
            <span>{alg}</span>
          </div>
        ))}
        <Badge status={state.status} />
      </div>
    </header>
  );
}
