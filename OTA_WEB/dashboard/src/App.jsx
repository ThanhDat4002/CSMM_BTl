

import { OTAProvider, useOTA } from './context/OTAContext';
import Header from './components/Header';
import ControlPanel from './components/ControlPanel';
import TerminalDashboard from './components/TerminalDashboard';
import ConfirmModal from './components/ConfirmModal';
import FirmwareHistory from './components/FirmwareHistory';
import ToastContainer from './components/Toast';

const TABS = [
  {
    id: 'pipeline',
    label: 'Đường ống',
    icon: (
      <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M13 10V3L4 14h7v7l9-11h-7z" />
      </svg>
    ),
  },
  {
    id: 'history',
    label: 'Lịch sử',
    icon: (
      <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
];

function Sidebar() {
  const { state, dispatch } = useOTA();

  return (
    <div
      className="sidebar-rail flex flex-col items-center py-4 gap-1.5 border-r border-cyan-900/20 flex-shrink-0"
      style={{ width: '60px' }}
    >
      {TABS.map(tab => {
        const isActive = state.activeTab === tab.id;
        return (
          <button
            key={tab.id}
            onClick={() => dispatch({ type: 'SET_TAB', payload: tab.id })}
            className={`sidebar-tab relative w-11 h-11 flex items-center justify-center transition-all duration-200 group ${
              isActive
                ? 'text-cyan-400 bg-cyan-950/60'
                : 'text-slate-600 hover:text-slate-400 hover:bg-slate-800/40'
            }`}
            title={tab.label}
          >
            {isActive && (
              <div
                className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-6 rounded-r-full bg-cyan-400"
                style={{ boxShadow: '0 0 10px #06b6d4, 0 0 4px #06b6d4' }}
              />
            )}
            {tab.icon}
            <div
              className="absolute left-full ml-3 px-3 py-1.5 rounded-lg text-xs font-bold tracking-wider text-cyan-300 whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50"
              style={{ background: 'rgba(30,41,59,0.95)', border: '1px solid rgba(6,182,212,0.15)', boxShadow: '0 4px 16px rgba(0,0,0,0.3)' }}
            >
              {tab.label}
            </div>
          </button>
        );
      })}

      <div className="mt-auto flex flex-col items-center gap-2">
        <div className="w-8 h-px bg-slate-800/60" />
        <div className="w-2.5 h-2.5 rounded-full bg-emerald-500" style={{ boxShadow: '0 0 10px #10b981, 0 0 4px #10b981' }} />
        <div className="text-slate-700 font-mono" style={{ fontSize: '9px' }}>v2.0</div>
      </div>
    </div>
  );
}

function ContentPanel() {
  const { state } = useOTA();
  switch (state.activeTab) {
    case 'pipeline': return <ControlPanel />;
    case 'history':  return <FirmwareHistory />;
    default:         return <ControlPanel />;
  }
}

function AppLayout() {
  const { state } = useOTA();

  return (
    <div className="min-h-screen flex flex-col grid-bg" style={{ background: '#0a0f1c' }}>
      {state.showConfirm && <ConfirmModal />}
      <ToastContainer />
      <Header />

      <main className="flex-1 flex p-3 gap-3" style={{ minHeight: 0 }}>
        <Sidebar />

        {/* Left panel */}
        <div className="panel-block flex-1 overflow-hidden" style={{ minWidth: 0 }}>
          <ContentPanel />
        </div>

        {/* Right panel: Terminal */}
        <div className="terminal-block flex-1 overflow-hidden" style={{ minWidth: 0, minHeight: '400px' }}>
          <TerminalDashboard />
        </div>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <OTAProvider>
      <AppLayout />
    </OTAProvider>
  );
}
