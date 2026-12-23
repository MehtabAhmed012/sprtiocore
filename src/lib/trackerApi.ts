/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

const API_BASE = '/api/tracker';

export class TrackerApiError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function trackerFetch<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {}
): Promise<T> {
  const { token, headers, ...rest } = options;
  const finalHeaders: Record<string, string> = {
    ...(headers as Record<string, string> | undefined),
  };

  if (rest.body && !finalHeaders['Content-Type']) {
    finalHeaders['Content-Type'] = 'application/json';
  }
  if (token) {
    finalHeaders.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...rest,
    headers: finalHeaders,
  });

  const contentType = response.headers.get('content-type') || '';
  let data: unknown = null;

  if (contentType.includes('application/json')) {
    data = await response.json().catch(() => null);
  } else {
    data = await response.text().catch(() => '');
  }

  if (!response.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed with status ${response.status}`;
    throw new TrackerApiError(response.status, errMsg);
  }

  return data as T;
}

export async function fetchPrivateScreenshotBlobUrl(
  screenshotId: string,
  adminToken: string
): Promise<string> {
  const response = await fetch(`${API_BASE}/admin/screenshots/${encodeURIComponent(screenshotId)}/image`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${adminToken}`,
    },
    cache: 'no-store',
  });

  if (!response.ok) {
    throw new TrackerApiError(response.status, 'Screenshot unavailable or auto-deleted.');
  }

  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

export async function downloadAttendanceCsv(
  adminToken: string,
  params: { employeeId?: string; startDate: string; endDate: string }
): Promise<void> {
  const qs = new URLSearchParams();
  if (params.employeeId && params.employeeId !== 'all') {
    qs.set('employeeId', params.employeeId);
  }
  qs.set('startDate', params.startDate);
  qs.set('endDate', params.endDate);

  const response = await fetch(`${API_BASE}/admin/reports/csv?${qs.toString()}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${adminToken}`,
    },
    cache: 'no-store',
  });

  if (!response.ok) {
    throw new TrackerApiError(response.status, 'Failed to export CSV report.');
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `spatiocore-attendance-${params.startDate}_to_${params.endDate}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
