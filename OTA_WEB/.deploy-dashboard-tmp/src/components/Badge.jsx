

export default function Badge({ status }) {
  const cfg = {
    idle:    { label: 'CHỜ',         bg: 'rgba(51,65,85,0.4)',    text: '#94a3b8', border: 'rgba(71,85,105,0.4)', shadow: 'none' },
    running: { label: 'ĐANG XỬ LÝ', bg: 'rgba(8,145,178,0.12)',  text: '#22d3ee', border: 'rgba(6,182,212,0.3)', shadow: '0 0 12px rgba(6,182,212,0.2)' },
    success: { label: 'THÀNH CÔNG',  bg: 'rgba(16,185,129,0.1)',  text: '#6ee7b7', border: 'rgba(16,185,129,0.3)', shadow: '0 0 12px rgba(16,185,129,0.2)' },
    error:   { label: 'LỖI',        bg: 'rgba(239,68,68,0.1)',   text: '#fca5a5', border: 'rgba(239,68,68,0.3)', shadow: '0 0 12px rgba(239,68,68,0.2)' },
  };
  const c = cfg[status] || cfg.idle;

  return (
    <span
      className={`tag-badge font-bold ${status === 'running' ? 'animate-pulse' : ''}`}
      style={{
        background: c.bg,
        color: c.text,
        border: `1px solid ${c.border}`,
        boxShadow: c.shadow,
      }}
    >
      {c.label}
    </span>
  );
}
