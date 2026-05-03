import { useRef } from 'react';
import { useOTA, formatBytes } from '../context/OTAContext';
import HexDecor from './HexDecor';
import OtaDeviceStatus from './OtaDeviceStatus';

function Field({ label, error, children }) {
  return (
    <div>
      <label className="block text-xs font-bold tracking-widest text-slate-400 mb-2">
        {label}
      </label>
      {children}
      {error && (
        <p className="text-xs text-red-400 mt-1.5 flex items-center gap-1">
          <span>⚠</span>{error}
        </p>
      )}
    </div>
  );
}

export default function ControlPanel() {
  const { state, dispatch, validate, fetchDevices } = useOTA();
  const {
    firmware, version, deviceMac, passcode, errors,
    devices, devLoading, devError, status, result,
  } = state;

  const fileInputRef = useRef(null);

  const handleFile = (file) => {
    if (!file) return;
    if (!file.name.endsWith('.bin')) {
      dispatch({ type: 'SET_ERRORS', payload: { ...errors, firmware: 'Tệp phải là firmware .bin' } });
      return;
    }
    dispatch({ type: 'SET_FIRMWARE', payload: file });
  };

  const isFormValid = !!(firmware && version && parseInt(version, 10) >= 1 && deviceMac && passcode);
  const selectedDevice = devices.find(d => d.mac === deviceMac);

  return (
    <div className="flex flex-col overflow-y-auto h-full">
      <div className="panel-header flex items-center gap-2">
        <div className="w-1.5 h-5 bg-cyan-500 rounded-full" style={{ boxShadow: '0 0 8px #06b6d4' }} />
        <span className="text-xs font-bold tracking-widest text-slate-300">
          PHÁT HÀNH FIRMWARE
        </span>
      </div>

      <div className="p-6 flex flex-col gap-5 relative">
        <HexDecor />

        <Field label="TỆP FIRMWARE" error={errors.firmware}>
          <div
            onClick={() => fileInputRef.current?.click()}
            onDrop={e => { e.preventDefault(); e.currentTarget.classList.remove('active'); handleFile(e.dataTransfer.files[0]); }}
            onDragOver={e => { e.preventDefault(); e.currentTarget.classList.add('active'); }}
            onDragLeave={e => { e.currentTarget.classList.remove('active'); }}
            className={`drop-zone cursor-pointer flex flex-col items-center justify-center gap-2 py-8 ${
              errors.firmware ? 'error' : firmware ? 'has-file' : ''
            }`}
          >
            <input ref={fileInputRef} type="file" accept=".bin" className="hidden" onChange={e => handleFile(e.target.files[0])} />
            {firmware ? (
              <>
                <svg viewBox="0 0 24 24" className="w-8 h-8 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <path d="M9 12l2 2 4-4M7.835 4.697a3.42 3.42 0 001.946-.806 3.42 3.42 0 014.438 0 3.42 3.42 0 001.946.806 3.42 3.42 0 013.138 3.138 3.42 3.42 0 00.806 1.946 3.42 3.42 0 010 4.438 3.42 3.42 0 00-.806 1.946 3.42 3.42 0 01-3.138 3.138 3.42 3.42 0 00-1.946.806 3.42 3.42 0 01-4.438 0 3.42 3.42 0 00-1.946-.806 3.42 3.42 0 01-3.138-3.138 3.42 3.42 0 00-.806-1.946 3.42 3.42 0 010-4.438 3.42 3.42 0 00.806-1.946 3.42 3.42 0 013.138-3.138z" />
                </svg>
                <span className="text-emerald-300 text-sm font-bold">{firmware.name}</span>
                <span className="text-slate-500 text-xs">{formatBytes(firmware.size)}</span>
                <button
                  onClick={e => { e.stopPropagation(); dispatch({ type: 'SET_FIRMWARE', payload: null }); }}
                  className="text-xs text-slate-600 hover:text-red-400 transition-colors mt-1 px-3 py-1 rounded-lg hover:bg-red-950/20"
                >
                  xóa
                </button>
              </>
            ) : (
              <>
                <svg viewBox="0 0 24 24" className="w-8 h-8 text-slate-600" fill="none" stroke="currentColor" strokeWidth="1">
                  <path d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
                <span className="text-slate-500 text-sm">
                  Kéo thả <span className="text-cyan-500 font-bold">.bin</span> hoặc nhấp để chọn
                </span>
                <span className="text-slate-600 text-xs">Tối đa 10 MB</span>
              </>
            )}
          </div>
        </Field>

        <Field label="PHIÊN BẢN FIRMWARE" error={errors.version}>
          <input
            type="number" min="1"
            value={version}
            onChange={e => dispatch({ type: 'SET_VERSION', payload: e.target.value })}
            placeholder="VD: 3"
            className={`input-styled w-full px-4 py-3 text-sm font-mono text-cyan-300 outline-none ${errors.version ? '!border-red-600/40' : ''}`}
          />
          <p className="text-xs text-slate-600 mt-1.5">Phải lớn hơn phiên bản firmware hiện tại của thiết bị</p>
        </Field>

        <Field label="THIẾT BỊ ĐÍCH" error={errors.deviceMac}>
          <select
            value={deviceMac}
            onChange={e => dispatch({ type: 'SET_DEVICE_MAC', payload: e.target.value })}
            disabled={devLoading}
            className={`input-styled w-full px-4 py-3 text-sm font-mono text-cyan-300 outline-none appearance-none ${errors.deviceMac ? '!border-red-600/40' : ''} ${devLoading ? 'opacity-50' : ''}`}
          >
            <option value="">{devLoading ? 'Đang tải thiết bị...' : '-- Chọn thiết bị --'}</option>
            {devices.map(d => (
              <option key={d.mac} value={d.mac} disabled={!d.hasKey}>
                {d.label} · {d.mac}{!d.hasKey ? ' (chưa có khóa)' : ''}
              </option>
            ))}
          </select>
          {devError && (
            <div className="mt-2 flex items-center justify-between text-xs">
              <span className="text-red-400">⚠ {devError}</span>
              <button onClick={fetchDevices} className="text-cyan-400 hover:text-cyan-300 underline underline-offset-2">Thử lại</button>
            </div>
          )}
          {selectedDevice && (
            <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-500">
              <div className={`w-2 h-2 rounded-full ${selectedDevice.hasKey ? 'bg-emerald-400' : 'bg-red-400'}`}
                style={{ boxShadow: selectedDevice.hasKey ? '0 0 6px #10b981' : '0 0 6px #ef4444' }}
              />
              <span>{selectedDevice.hasKey ? 'Khóa công khai đã đăng ký' : 'Chưa có khóa - không thể mã hóa'}</span>
            </div>
          )}
        </Field>

        <Field label="MẬT KHẨU QUẢN TRỊ" error={errors.passcode}>
          <input
            type="password"
            value={passcode}
            onChange={e => dispatch({ type: 'SET_PASSCODE', payload: e.target.value })}
            placeholder="Nhập mật khẩu quản trị"
            className={`input-styled w-full px-4 py-3 text-sm font-mono outline-none ${errors.passcode ? '!border-red-600/40' : ''}`}
            style={{ color: '#94a3b8' }}
          />
        </Field>

        <button
          onClick={() => { if (validate()) dispatch({ type: 'SHOW_CONFIRM' }); }}
          disabled={status === 'running'}
          title={!isFormValid ? 'Điền đầy đủ thông tin để phát hành' : ''}
          className={`w-full py-3.5 font-bold text-sm tracking-widest transition-all duration-200 ${
            status === 'running' || !isFormValid
              ? 'bg-slate-800/60 text-slate-500 cursor-not-allowed rounded-xl'
              : 'btn-primary text-slate-900'
          }`}
        >
          {status === 'running' ? (
            <span className="flex items-center justify-center gap-2">
              <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              ĐANG XỬ LÝ...
            </span>
          ) : 'ĐÓNG GÓI & PHÁT HÀNH OTA'}
        </button>

        {result && status === 'success' && (
          <div className="result-card border border-emerald-700/40 p-4 text-xs font-mono" style={{ background: 'rgba(16,185,129,0.06)' }}>
            <div className="text-emerald-400 font-bold mb-2">ĐÃ PHÁT HÀNH GÓI OTA</div>
            <div className="space-y-1.5 text-slate-400">
              {[
                ['hash', result.firmware_hash?.slice(0, 32) + '...'],
                ['kích thước', formatBytes(result.package_size_bytes)],
                ['đường dẫn', result.storage_path],
              ].map(([k, v]) => (
                <div key={k}>
                  <span className="text-slate-500 w-16 inline-block">{k}</span>
                  <span className="text-slate-300 break-all">{v}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <OtaDeviceStatus />
      </div>
    </div>
  );
}
