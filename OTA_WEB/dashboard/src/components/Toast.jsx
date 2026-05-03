

import { useEffect } from 'react';
import { useOTA } from '../context/OTAContext';

const VARIANTS = {
  success: { border: 'rgba(16,185,129,0.3)', bg: 'rgba(16,185,129,0.08)', text: 'text-emerald-300', icon: '✓' },
  error:   { border: 'rgba(239,68,68,0.3)',  bg: 'rgba(239,68,68,0.08)',  text: 'text-red-300',     icon: '✗' },
  warn:    { border: 'rgba(245,158,11,0.3)', bg: 'rgba(245,158,11,0.08)', text: 'text-yellow-300',  icon: '⚠' },
  info:    { border: 'rgba(6,182,212,0.3)',  bg: 'rgba(6,182,212,0.08)',  text: 'text-cyan-300',    icon: 'ℹ' },
};

function ToastItem({ toast }) {
  const { dispatch } = useOTA();
  const v = VARIANTS[toast.variant] || VARIANTS.info;

  useEffect(() => {
    const timer = setTimeout(() => {
      dispatch({ type: 'REMOVE_TOAST', payload: toast.id });
    }, 4000);
    return () => clearTimeout(timer);
  }, [toast.id, dispatch]);

  return (
    <div
      className="flex items-center gap-3 px-4 py-3.5 backdrop-blur-xl toast-slide-in"
      style={{
        background: v.bg,
        border: `1px solid ${v.border}`,
        borderRadius: '14px',
        minWidth: '280px',
        maxWidth: '400px',
        boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
      }}
    >
      <span className={`text-lg ${v.text}`}>{v.icon}</span>
      <span className={`text-xs font-medium ${v.text}`}>{toast.message}</span>
      <button
        onClick={() => dispatch({ type: 'REMOVE_TOAST', payload: toast.id })}
        className="ml-auto text-slate-500 hover:text-slate-300 transition-colors text-xs px-1.5 py-0.5 rounded-lg hover:bg-slate-800/40"
      >
        ✕
      </button>
    </div>
  );
}

export default function ToastContainer() {
  const { state } = useOTA();
  if (!state.toasts.length) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2">
      {state.toasts.map(toast => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
