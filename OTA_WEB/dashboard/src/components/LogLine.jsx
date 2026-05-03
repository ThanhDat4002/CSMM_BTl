
import { ts } from '../context/OTAContext';

const TAG_COLORS = {
  INIT: '#94a3b8', HASH: '#c084fc', SIGN: '#fbbf24', KEYGEN: '#60a5fa',
  ENC: '#22d3ee', ECIES: '#2dd4bf', PKG: '#fb923c', STORE: '#34d399',
  DB: '#4ade80', ERR: '#f87171', DONE: '#86efac', WARN: '#facc15',
  OTA: '#22d3ee', BAT_DAU: '#94a3b8', HOAN_TAT: '#86efac', LOI: '#f87171', CANH_BAO: '#facc15',
};

export default function LogLine({ line, index }) {
  const tag = line.tag || 'INFO';
  const color = TAG_COLORS[tag] || '#94a3b8';
  const textColor =
    line.level === 'error'   ? '#f87171' :
    line.level === 'warn'    ? '#facc15' :
    line.level === 'success' ? '#86efac' : '#cbd5e1';

  return (
    <div
      className="font-mono text-xs leading-relaxed opacity-0"
      style={{
        animation: 'fadeIn 0.12s ease forwards',
        animationDelay: `${Math.min(index * 15, 200)}ms`,
      }}
    >
      <span style={{ color: '#334155' }} className="select-none mr-2">
        {String(index + 1).padStart(3, '0')}
      </span>
      <span style={{ color: '#475569' }} className="mr-3 select-none">
        {ts()}
      </span>
      <span className="mr-2 font-bold" style={{ color }}>
        [{tag.padEnd(5)}]
      </span>
      <span style={{ color: textColor }}>
        {line.text}
      </span>
    </div>
  );
}

export { TAG_COLORS };
