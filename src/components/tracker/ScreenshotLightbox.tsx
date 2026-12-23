/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { X, Loader2, Trash2, AlertCircle, Maximize2 } from 'lucide-react';
import { fetchPrivateScreenshotBlobUrl } from '../../lib/trackerApi';
import { formatBytes, formatPktDateTime, getScreenshotEventLabel } from '../../lib/trackerTime';
import type { ScreenshotMetaDTO } from '../../types/tracker';

interface PrivateScreenshotThumbProps {
  screenshot: ScreenshotMetaDTO;
  adminToken: string;
  onOpenFull: (shot: ScreenshotMetaDTO, blobUrl: string) => void;
}

export function PrivateScreenshotThumb({
  screenshot,
  adminToken,
  onOpenFull,
}: PrivateScreenshotThumbProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(!screenshot.deleted);

  useEffect(() => {
    if (screenshot.deleted) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    setLoading(true);
    setError(null);

    fetchPrivateScreenshotBlobUrl(screenshot.id, adminToken)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        objectUrl = url;
        setBlobUrl(url);
      })
      .catch(() => {
        if (!cancelled) {
          setError('Expired / unavailable');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [screenshot.id, screenshot.deleted, adminToken]);

  if (screenshot.deleted) {
    return (
      <div className="w-36 h-24 rounded-lg border border-dashed border-black/15 dark:border-white/15 bg-black/5 dark:bg-white/5 flex flex-col items-center justify-center p-2 text-center">
        <Trash2 size={14} className="text-text-muted mb-1" />
        <span className="font-mono text-[9px] text-text-muted uppercase">
          {getScreenshotEventLabel(screenshot.eventType)}
        </span>
        <span className="text-[9px] text-text-muted/70">Deleted</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => blobUrl && onOpenFull(screenshot, blobUrl)}
      disabled={!blobUrl}
      className="group relative w-36 h-24 rounded-lg overflow-hidden border border-primary/25 bg-black/40 hover:border-primary transition-colors text-left cursor-pointer disabled:cursor-default shrink-0"
      title={`View full screenshot (${getScreenshotEventLabel(screenshot.eventType)})`}
    >
      {loading && (
        <div className="w-full h-full flex items-center justify-center text-primary">
          <Loader2 size={16} className="animate-spin" />
        </div>
      )}
      {!loading && error && (
        <div className="w-full h-full flex flex-col items-center justify-center p-1 text-center text-red-400">
          <AlertCircle size={14} className="mb-1" />
          <span className="text-[9px] font-mono">{error}</span>
        </div>
      )}
      {!loading && blobUrl && (
        <>
          <img
            src={blobUrl}
            alt={`${getScreenshotEventLabel(screenshot.eventType)} screenshot`}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
            <Maximize2 size={16} className="text-white" />
          </div>
          <div className="absolute bottom-0 inset-x-0 bg-black/75 px-1.5 py-0.5 flex items-center justify-between text-[9px] font-mono text-white">
            <span className="truncate">{getScreenshotEventLabel(screenshot.eventType)}</span>
            <span className="text-primary">{formatBytes(screenshot.sizeBytes)}</span>
          </div>
        </>
      )}
    </button>
  );
}

interface ScreenshotLightboxProps {
  screenshot: ScreenshotMetaDTO | null;
  blobUrl: string | null;
  employeeName?: string;
  onClose: () => void;
  onDelete?: (id: string) => void;
}

export function ScreenshotLightbox({
  screenshot,
  blobUrl,
  employeeName,
  onClose,
  onDelete,
}: ScreenshotLightboxProps) {
  useEffect(() => {
    if (!screenshot) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [screenshot, onClose]);

  if (!screenshot || !blobUrl) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-6xl bg-card-base border border-primary/30 rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-black/10 dark:border-white/10">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-[10px] uppercase tracking-wider bg-primary/15 text-primary border border-primary/30 px-2 py-0.5 rounded">
                {getScreenshotEventLabel(screenshot.eventType)}
              </span>
              {employeeName && (
                <span className="font-display text-sm font-bold text-text-base">{employeeName}</span>
              )}
            </div>
            <p className="font-mono text-[11px] text-text-muted">
              {formatPktDateTime(screenshot.capturedAt)} PKT · {screenshot.width}×{screenshot.height} ·{' '}
              {formatBytes(screenshot.sizeBytes)} · Auto-deletes {formatPktDateTime(screenshot.expiresAt)} PKT
            </p>
          </div>

          <div className="flex items-center gap-2">
            {onDelete && (
              <button
                type="button"
                onClick={() => onDelete(screenshot.id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20 text-xs font-mono cursor-pointer"
              >
                <Trash2 size={13} /> Delete Now
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg border border-black/15 dark:border-white/15 hover:border-primary/50 text-text-base cursor-pointer"
              aria-label="Close preview"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-black/70 p-4 flex items-center justify-center">
          <img
            src={blobUrl}
            alt={`${getScreenshotEventLabel(screenshot.eventType)} full screenshot`}
            className="max-w-full max-h-[75vh] object-contain rounded-lg border border-white/10"
          />
        </div>
      </div>
    </div>
  );
}
