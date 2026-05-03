const API_BASE = import.meta.env.VITE_API_URL || '/api';

async function parseJsonSafely(res) {
  const raw = await res.text();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function fetchJsonOrThrow(url, fallbackMessage) {
  const res = await fetch(url);
  const data = await parseJsonSafely(res);

  if (!res.ok) {
    const errMessage = data?.error || fallbackMessage || `Request failed (${res.status})`;
    throw new Error(errMessage);
  }

  if (!data) {
    throw new Error('Backend returned an empty or invalid JSON response');
  }

  return data;
}

/**
 * Fetch registered devices from backend.
 * @returns {Promise<{devices: Array, source: string}>}
 */
export async function getDevices() {
  return fetchJsonOrThrow(
    `${API_BASE}/devices`,
    'Cannot load devices. Check backend API is running on port 3001.'
  );
}

/**
 * Upload firmware via SSE streaming endpoint.
 * Parses Server-Sent Events and calls onEvent for each.
 *
 * @param {FormData} formData - firmware, version, deviceMac, adminPasscode
 * @param {function} onEvent  - callback({ type: 'log'|'done', payload })
 * @param {AbortSignal} [signal] - optional AbortController signal
 * @returns {Promise<void>}
 */
export async function uploadFirmwareSSE(formData, onEvent, signal) {
  const response = await fetch(`${API_BASE}/admin/upload-stream`, {
    method: 'POST',
    body: formData,
    signal,
  });

  if (!response.ok || !response.body) {
    const raw = await response.text().catch(() => '');
    let message = `Server error (${response.status})`;
    if (raw) {
      try {
        const err = JSON.parse(raw);
        message = err?.error || message;
      } catch {
        message = `${message}: ${raw.slice(0, 240)}`;
      }
    }
    throw new Error(message);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let event = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();

    for (const line of lines) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        try {
          const payload = JSON.parse(line.slice(5).trim());
          if (event) {
            onEvent({ type: event, payload });
          }
        } catch {
          // Skip malformed JSON chunks
        }
        event = null;
      }
    }
  }
}

/**
 * Check OTA update status for a device.
 * @param {string} mac - Device MAC address
 * @param {string|number} currentVersion
 * @returns {Promise<{ok: boolean, data: object}>}
 */
export async function checkOtaStatus(mac, currentVersion) {
  return fetchJsonOrThrow(
    `${API_BASE}/ota/check?mac=${encodeURIComponent(mac)}&current_version=${currentVersion}`,
    'Cannot query OTA status'
  );
}

/**
 * Fetch firmware release history.
 * @param {string} [mac] - Optional MAC filter
 * @returns {Promise<{releases: Array}>}
 */
export async function getFirmwareHistory(mac) {
  const params = mac ? `?mac=${encodeURIComponent(mac)}` : '';
  return fetchJsonOrThrow(`${API_BASE}/firmware/history${params}`, 'Failed to fetch history');
}

/**
 * Fetch OTA status from RTDB for a specific device.
 * @param {string} mac - Device MAC address
 * @returns {Promise<{mac: string, ota_status: object}>}
 */
export async function getOtaDeviceStatus(mac) {
  return fetchJsonOrThrow(
    `${API_BASE}/ota/status/${encodeURIComponent(mac)}`,
    'Failed to fetch OTA status'
  );
}

/**
 * Fetch OTA status from RTDB for all devices.
 * @returns {Promise<{devices: Array}>}
 */
export async function getAllOtaStatus() {
  return fetchJsonOrThrow(`${API_BASE}/ota/status`, 'Failed to fetch OTA statuses');
}

export { API_BASE };
