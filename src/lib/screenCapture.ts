/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface BrowserSupportResult {
  supported: boolean;
  browserName: string;
  isMobile: boolean;
  reason: string | null;
}

/**
 * Checks whether the visitor is using Desktop Google Chrome or Microsoft Edge
 * with Screen Capture API support. Mobile devices, Safari, Firefox, and Opera
 * are gracefully blocked with a clear user message.
 */
export function detectTrackerBrowserSupport(): BrowserSupportResult {
  if (typeof navigator === 'undefined') {
    return { supported: false, browserName: 'Unknown', isMobile: false, reason: 'Browser unavailable.' };
  }

  const ua = navigator.userAgent || '';
  const uaData = (navigator as Navigator & {
    userAgentData?: { mobile?: boolean; brands?: Array<{ brand: string }> };
  }).userAgentData;

  const isMobileUa =
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet/i.test(ua);
  const isTouchTablet =
    navigator.platform === 'MacIntel' && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1;
  const isMobile = Boolean(uaData?.mobile) || isMobileUa || isTouchTablet;

  if (isMobile) {
    return {
      supported: false,
      browserName: 'Mobile / Tablet Browser',
      isMobile: true,
      reason:
        'Employee work tracking with full-screen capture is only available on Desktop Google Chrome or Microsoft Edge. Please open this page on your Windows or macOS computer.',
    };
  }

  const isEdge = /Edg\//i.test(ua);
  const isOpera = /OPR\/|Opera/i.test(ua);
  const isFirefox = /Firefox\//i.test(ua);
  const isChrome = /Chrome\//i.test(ua) && !isEdge && !isOpera;
  const isSafari = /Safari\//i.test(ua) && !/Chrome\//i.test(ua) && !isEdge;
  const hasDisplayMedia =
    typeof navigator.mediaDevices !== 'undefined' &&
    typeof navigator.mediaDevices.getDisplayMedia === 'function';

  if (isEdge && hasDisplayMedia) {
    return { supported: true, browserName: 'Microsoft Edge (Desktop)', isMobile: false, reason: null };
  }

  if (isChrome && hasDisplayMedia) {
    return { supported: true, browserName: 'Google Chrome (Desktop)', isMobile: false, reason: null };
  }

  let browserName = 'Unsupported Browser';
  if (isFirefox) browserName = 'Mozilla Firefox';
  else if (isSafari) browserName = 'Apple Safari';
  else if (isOpera) browserName = 'Opera';

  return {
    supported: false,
    browserName,
    isMobile: false,
    reason: !hasDisplayMedia
      ? 'Your browser does not support the Screen Capture API over HTTPS. Please use Desktop Google Chrome or Microsoft Edge.'
      : `You are currently using ${browserName}. Work tracking is restricted to Desktop Google Chrome or Microsoft Edge for reliable entire-screen capture.`,
  };
}

export interface ScreenShareResult {
  stream: MediaStream;
  displaySurface: 'monitor';
}

export class ScreenShareError extends Error {
  public readonly code:
    | 'CANCELLED'
    | 'NOT_ENTIRE_SCREEN'
    | 'UNSUPPORTED'
    | 'IFRAME_BLOCKED'
    | 'FAILED';

  constructor(
    code: 'CANCELLED' | 'NOT_ENTIRE_SCREEN' | 'UNSUPPORTED' | 'IFRAME_BLOCKED' | 'FAILED',
    message: string
  ) {
    super(message);
    this.code = code;
  }
}

export function isEmbeddedInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * Prompts the employee to share their ENTIRE screen.
 * Immediately stops the stream and throws NOT_ENTIRE_SCREEN if a single tab or window is selected.
 * Explicitly detects iframe/permissions-policy blocks so the UI can guide the user to open a new tab.
 */
export async function requestEntireScreenShare(): Promise<ScreenShareResult> {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
    if (isEmbeddedInIframe()) {
      throw new ScreenShareError(
        'IFRAME_BLOCKED',
        'Screen sharing is blocked inside this embedded preview window. Click "Open in New Tab" to use the tracker directly in Chrome or Edge.'
      );
    }
    throw new ScreenShareError(
      'UNSUPPORTED',
      'Screen Capture API is not available in this browser. Make sure you are on HTTPS using Desktop Google Chrome or Microsoft Edge.'
    );
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        displaySurface: 'monitor',
      } as MediaTrackConstraints,
      audio: false,
    });
  } catch (err: unknown) {
    const domErr = err as { name?: string; message?: string };
    const msg = (domErr?.message || '').toLowerCase();

    // Detect Permissions-Policy / embedded iframe block
    if (
      msg.includes('permissions policy') ||
      msg.includes('permission policy') ||
      msg.includes('display-capture') ||
      msg.includes('disallowed by')
    ) {
      throw new ScreenShareError(
        'IFRAME_BLOCKED',
        'Screen sharing is blocked inside this embedded preview frame. Click "Open Tracker in New Tab" below and press Share Entire Screen there.'
      );
    }

    // Fallback if the browser rejects the displaySurface constraint hint
    if (domErr?.name === 'TypeError' || domErr?.name === 'OverconstrainedError') {
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: false,
        });
      } catch (fallbackErr: unknown) {
        const fErr = fallbackErr as { name?: string; message?: string };
        const fMsg = (fErr?.message || '').toLowerCase();
        if (
          fMsg.includes('permissions policy') ||
          fMsg.includes('permission policy') ||
          fMsg.includes('display-capture')
        ) {
          throw new ScreenShareError(
            'IFRAME_BLOCKED',
            'Screen sharing is blocked inside this embedded preview frame. Click "Open Tracker in New Tab" below and press Share Entire Screen there.'
          );
        }
        if (fErr?.name === 'NotAllowedError' || fErr?.name === 'AbortError') {
          throw new ScreenShareError(
            'CANCELLED',
            'Screen sharing was cancelled or permission was denied. Please click Share Entire Screen and choose your Entire Screen.'
          );
        }
        throw new ScreenShareError(
          'FAILED',
          `Could not start screen sharing (${fErr?.name || 'Error'}: ${fErr?.message || 'check browser screen recording permissions'}).`
        );
      }
    } else if (domErr?.name === 'NotAllowedError' || domErr?.name === 'AbortError') {
      if (isEmbeddedInIframe()) {
        throw new ScreenShareError(
          'IFRAME_BLOCKED',
          'Screen sharing was denied or blocked by the embedded preview frame. Click "Open Tracker in New Tab" and try again in Desktop Chrome or Edge.'
        );
      }
      throw new ScreenShareError(
        'CANCELLED',
        'Screen sharing was cancelled or permission was denied. Click Share Entire Screen and select the "Entire Screen" tab.'
      );
    } else {
      throw new ScreenShareError(
        'FAILED',
        `Could not start screen sharing (${domErr?.name || 'Error'}: ${domErr?.message || 'please check browser screen recording permissions'}).`
      );
    }
  }

  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    stopMediaStream(stream);
    throw new ScreenShareError('FAILED', 'No video track was provided by the screen share.');
  }

  const settings = videoTrack.getSettings() as MediaTrackSettings & { displaySurface?: string };
  if (settings.displaySurface === 'browser' || settings.displaySurface === 'window') {
    stopMediaStream(stream);
    const chosen = settings.displaySurface === 'browser' ? 'a browser tab' : 'a single window';
    throw new ScreenShareError(
      'NOT_ENTIRE_SCREEN',
      `You selected ${chosen}. Please choose the "Entire Screen" option to continue.`
    );
  }

  return { stream, displaySurface: 'monitor' };
}

export function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already stopped tracks
    }
  }
}

export interface CompressedScreenshot {
  imageBase64: string;
  width: number;
  height: number;
  sizeBytes: number;
  mimeType: 'image/webp' | 'image/jpeg';
}

/**
 * Checks whether a captured canvas frame is completely uniform (e.g., all-black before compositor draws).
 */
function isUniformBlankFrame(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  try {
    const samplePositions = [
      [0.2, 0.2],
      [0.5, 0.2],
      [0.8, 0.2],
      [0.2, 0.5],
      [0.5, 0.5],
      [0.8, 0.5],
      [0.2, 0.8],
      [0.5, 0.8],
      [0.8, 0.8],
    ];
    let firstR = -1;
    let firstG = -1;
    let firstB = -1;
    for (const [fx, fy] of samplePositions) {
      const x = Math.min(w - 1, Math.max(0, Math.floor(w * fx)));
      const y = Math.min(h - 1, Math.max(0, Math.floor(h * fy)));
      const data = ctx.getImageData(x, y, 1, 1).data;
      if (firstR === -1) {
        firstR = data[0];
        firstG = data[1];
        firstB = data[2];
      } else if (data[0] !== firstR || data[1] !== firstG || data[2] !== firstB) {
        return false;
      }
    }
    // Solid black (0,0,0) across all 9 sample points right after share start usually means frame not ready yet
    return firstR === 0 && firstG === 0 && firstB === 0;
  } catch {
    return false;
  }
}

function encodeCanvasToCompressedScreenshot(
  canvas: HTMLCanvasElement,
  quality: number
): CompressedScreenshot {
  let dataUrl = canvas.toDataURL('image/webp', quality);
  let mimeType: 'image/webp' | 'image/jpeg' = 'image/webp';

  if (!dataUrl.startsWith('data:image/webp')) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    mimeType = 'image/jpeg';
  }

  const base64Part = dataUrl.split(',')[1] || '';
  const sizeBytes = Math.floor((base64Part.length * 3) / 4);

  return {
    imageBase64: dataUrl,
    width: canvas.width,
    height: canvas.height,
    sizeBytes,
    mimeType,
  };
}

async function tryImageCaptureGrab(
  track: MediaStreamTrack,
  maxWidth: number,
  quality: number
): Promise<CompressedScreenshot | null> {
  const ImageCaptureCtor = (
    window as unknown as {
      ImageCapture?: new (t: MediaStreamTrack) => { grabFrame: () => Promise<ImageBitmap> };
    }
  ).ImageCapture;
  if (!ImageCaptureCtor) return null;

  try {
    const capture = new ImageCaptureCtor(track);
    const bitmap = await capture.grabFrame();
    const srcW = bitmap.width;
    const srcH = bitmap.height;
    if (!srcW || !srcH) {
      bitmap.close?.();
      return null;
    }

    const scale = srcW > maxWidth ? maxWidth / srcW : 1;
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close?.();
      return null;
    }

    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    bitmap.close?.();

    if (isUniformBlankFrame(ctx, targetW, targetH)) {
      return null;
    }

    return encodeCanvasToCompressedScreenshot(canvas, quality);
  } catch {
    return null;
  }
}

async function captureViaVideoElement(
  stream: MediaStream,
  maxWidth: number,
  quality: number
): Promise<CompressedScreenshot> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute('aria-hidden', 'true');
  // Attach invisibly so Chrome/Edge does not throttle frame decoding on detached elements
  video.style.position = 'fixed';
  video.style.left = '-9999px';
  video.style.top = '0';
  video.style.width = '1px';
  video.style.height = '1px';
  video.style.opacity = '0';
  video.style.pointerEvents = 'none';
  document.body.appendChild(video);

  try {
    video.srcObject = stream;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };

      const timer = window.setTimeout(() => {
        if (video.readyState >= 2 && video.videoWidth > 0) {
          done();
        } else {
          done(new Error('Timed out waiting for screen capture frame.'));
        }
      }, 7000);

      const onReady = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2) {
          done();
        }
      };

      video.addEventListener('loadeddata', onReady);
      video.addEventListener('canplay', onReady);
      video.addEventListener('loadedmetadata', () => {
        video
          .play()
          .then(() => {
            if (video.readyState >= 2 && video.videoWidth > 0) {
              done();
            }
          })
          .catch((err) => done(err instanceof Error ? err : new Error('Video playback failed.')));
      });

      video.addEventListener('error', () => {
        done(new Error('Failed to read screen capture video feed.'));
      });
    });

    // Wait briefly for compositor to paint a real frame (avoids throttling on unfocused tab)
    await new Promise((resolve) => window.setTimeout(resolve, 250));

    const srcW = video.videoWidth || 1280;
    const srcH = video.videoHeight || 720;
    const scale = srcW > maxWidth ? maxWidth / srcW : 1;
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context is unavailable.');
    }

    ctx.drawImage(video, 0, 0, targetW, targetH);

    // If first frame is all black, give Chrome/Edge one more short moment to render
    if (isUniformBlankFrame(ctx, targetW, targetH)) {
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      ctx.drawImage(video, 0, 0, targetW, targetH);
    }

    return encodeCanvasToCompressedScreenshot(canvas, quality);
  } finally {
    try {
      video.pause();
      video.srcObject = null;
      video.remove();
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Captures a single frame from an active screen-share MediaStream,
 * resizes it to maxWidth=1280, and compresses it to WebP (or JPEG fallback).
 * Uses Chromium's ImageCapture.grabFrame() first for instant crisp captures,
 * falling back to an attached hidden <video> element if unavailable or blank.
 */
export async function captureAndCompressScreenshot(
  stream: MediaStream,
  maxWidth = 1280,
  quality = 0.68
): Promise<CompressedScreenshot> {
  const track = stream.getVideoTracks()[0];
  if (!track || track.readyState !== 'live') {
    throw new Error('Screen sharing stream is no longer live.');
  }

  // First try instant frame grab via ImageCapture (Chrome/Edge)
  const grabbed = await tryImageCaptureGrab(track, maxWidth, quality);
  if (grabbed) {
    return grabbed;
  }

  // Fallback to video element (retries once automatically on transient blank/timeout)
  return captureViaVideoElement(stream, maxWidth, quality);
}
