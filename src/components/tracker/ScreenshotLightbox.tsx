/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { X, Trash2, Maximize2, Camera, Database, ImageOff } from 'lucide-react';
import { fetchPrivateScreenshotBlobUrl } from '../../lib/trackerFirestore';
import { formatBytes, formatPktDateTime, getScreenshotEventLabel } from '../../lib/trackerTime';
import type { ScreenshotMetaDTO } from '../../types/tracker';

interface PrivateScreenshotThumbProps {
  screenshot: ScreenshotMetaDTO;
  onOpenFull: (shot: ScreenshotMetaDTO, blobUrl: string) => void;
  compact?: boolean;
  caption?: string;
}

export function PrivateScreenshotThumb({
  screenshot,
  onOpenFull,
  compact = false,
  caption,
}: PrivateScreenshotThumbProps) {
  const isServerPrivate =
    !screenshot.deleted &&
    screenshot.storageBackend === 'server_private' &&
    Boolean(screenshot.downloadUrl?.startsWith('/api/tracker-screenshots/'));
  const directFirebaseUrl =
    !screenshot.deleted &&
    screenshot.storageBackend === 'firebase_storage' &&
    screenshot.downloadUrl
      ? screenshot.downloadUrl
      : null;

  const [resolvedUrl, setResolvedUrl] = useState<string | null>(directFirebaseUrl);
  const [loaded, setLoaded] = useState(false);
  const [errored, setErrored] = useState(false);
  const sizeClass = compact ? 'w-20 h-12 rounded-md' : 'w-36 h-24 rounded-lg';

  useEffect(() => {
    setLoaded(false);
    setErrored(false);

    if (directFirebaseUrl) {
      setResolvedUrl(directFirebaseUrl);
      return;
    }

    if (!isServerPrivate || !screenshot.downloadUrl) {
      setResolvedUrl(null);
      return;
    }

    let cancelled = false;
    fetchPrivateScreenshotBlobUrl(screenshot.downloadUrl)
      .then((objUrl) => {
        if (!cancelled) setResolvedUrl(objUrl);
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedUrl(null);
          setErrored(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [directFirebaseUrl, isServerPrivate, screenshot.downloadUrl]);

  if (screenshot.deleted) {
    return (
      <div
        className={`${sizeClass} border border-dashed border-black/15 dark:border-white/15 bg-black/5 dark:bg-white/5 flex flex-col items-center justify-center p-1.5 text-center shrink-0`}
      >
        <Trash2 size={compact ? 11 : 14} className="text-text-muted mb-0.5" />
        {!compact && (
          <>
            <span className="font-mono text-[9px] text-text-muted uppercase">
              {getScreenshotEventLabel(screenshot.eventType)}
            </span>
            <span className="text-[9px] text-text-muted/70">Deleted</span>
          </>
        )}
      </div>
    );
  }

  if ((!isServerPrivate && !directFirebaseUrl) || errored) {
    return (
      <div
        className={`${sizeClass} border border-primary/25 bg-black/5 dark:bg-white/5 flex flex-col items-center justify-center p-1.5 text-center shrink-0`}
        title={
          errored
            ? 'Screenshot image could not be loaded from private_data/screenshots.'
            : 'Capture metadata recorded in Firestore without a stored image file.'
        }
      >
        {errored ? (
          <ImageOff size={compact ? 11 : 14} className="text-amber-400 mb-0.5" />
        ) : (
          <Database size={compact ? 11 : 14} className="text-primary mb-0.5" />
        )}
        {!compact && (
          <>
            <span className="font-mono text-[9px] text-text-base uppercase truncate w-full">
              {getScreenshotEventLabel(screenshot.eventType)}
            </span>
            <span className="text-[9px] text-text-muted">
              {errored ? 'Unavailable' : 'Metadata only'}
            </span>
            <span className="font-mono text-[8px] text-primary/80">
              {screenshot.width}×{screenshot.height}
            </span>
          </>
        )}
      </div>
    );
  }

  if (!resolvedUrl) {
    return (
      <div
        className={`${sizeClass} border border-primary/20 bg-black/15 dark:bg-white/10 animate-pulse shrink-0`}
        aria-label="Loading screenshot"
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => onOpenFull(screenshot, resolvedUrl)}
      className={`group relative ${sizeClass} overflow-hidden border border-primary/25 bg-black/40 hover:border-primary transition-colors text-left cursor-pointer shrink-0`}
      title={`View full screenshot (${getScreenshotEventLabel(screenshot.eventType)})`}
    >
      {!loaded && (
        <div className="absolute inset-0 bg-black/15 dark:bg-white/10 animate-pulse" />
      )}
      <img
        src={resolvedUrl}
        alt={`${getScreenshotEventLabel(screenshot.eventType)} screenshot`}
        loading="lazy"
        decoding="async"
        onLoad={() => setLoaded(true)}
        onError={() => setErrored(true)}
        className={`w-full h-full object-cover group-hover:scale-105 transition-all duration-300 ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
        <Maximize2 size={compact ? 12 : 16} className="text-white" />
      </div>
      {!compact && (
        <div className="absolute bottom-0 inset-x-0 bg-black/75 px-1.5 py-0.5 flex items-center justify-between text-[9px] font-mono text-white">
          <span className="truncate">{caption || getScreenshotEventLabel(screenshot.eventType)}</span>
          <span className="text-primary">{formatBytes(screenshot.sizeBytes)}</span>
        </div>
      )}
    </button>
  );
}

interface ScreenshotLightboxProps {
  screenshot: ScreenshotMetaDTO | null;
  blobUrl: string | null;
  employeeName?: string;
  onClose: () => void;
  onDelete?: (shot: ScreenshotMetaDTO) => void;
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
              <span className="font-mono text-[10px] uppercase tracking-wider bg-primary/15 text-primary border border-primary/30 px-2 py-0.5 rounded inline-flex items-center gap-1">
                <Camera size={11} />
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
                onClick={() => onDelete(screenshot)}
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
