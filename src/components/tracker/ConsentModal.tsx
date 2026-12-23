/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { ShieldCheck, Camera, Lock, Clock, EyeOff, CheckCircle2, Loader2 } from 'lucide-react';

interface ConsentModalProps {
  employeeName: string;
  retentionDays: number;
  consentVersion: string;
  submitting: boolean;
  onAccept: () => Promise<void>;
  onCancel?: () => void;
}

export default function ConsentModal({
  employeeName,
  retentionDays,
  consentVersion,
  submitting,
  onAccept,
  onCancel,
}: ConsentModalProps) {
  const [checked, setChecked] = useState(false);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-xl bg-card-base border border-primary/30 rounded-2xl shadow-2xl overflow-hidden">
        <div className="h-1 w-full bg-gradient-to-r from-primary via-secondary to-accent" />

        <div className="p-6 sm:p-7 space-y-5">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-xl bg-primary/15 border border-primary/30 flex items-center justify-center shrink-0 text-primary">
              <ShieldCheck size={22} />
            </div>
            <div>
              <span className="font-mono text-[10px] tracking-[2px] uppercase text-primary block mb-1">
                Notice &amp; Informed Consent · {consentVersion}
              </span>
              <h2 className="font-display text-lg sm:text-xl font-bold text-text-base">
                Screen Capture &amp; Attendance Privacy Notice
              </h2>
            </div>
          </div>

          <p className="text-sm text-text-muted leading-relaxed">
            Hello <strong className="text-text-base">{employeeName}</strong>, before you start tracking work for the first time, please review how SpatioCore Tech records your attendance and screen captures:
          </p>

          <div className="grid sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-text-base">
                <Camera size={15} className="text-primary shrink-0" />
                <span>What is captured</span>
              </div>
              <p className="text-text-muted leading-relaxed">
                Compressed snapshots of your <strong>entire screen</strong> (no audio, no webcam, no keystrokes) plus server-verified start, break, resume, and stop timestamps.
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-text-base">
                <EyeOff size={15} className="text-accent shrink-0" />
                <span>When it captures</span>
              </div>
              <p className="text-text-muted leading-relaxed">
                <strong>Only</strong> when you click Start Work, Break, Resume, or Stop Work. <strong>No screenshots are taken during breaks.</strong> Screen sharing stops completely after Stop Work.
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-text-base">
                <Lock size={15} className="text-secondary shrink-0" />
                <span>Who can view it</span>
              </div>
              <p className="text-text-muted leading-relaxed">
                Screenshots are stored in <strong>private, non-public storage</strong> and are accessible exclusively to authorized SpatioCore Tech administrators. Other employees cannot view your data.
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-text-base">
                <Clock size={15} className="text-primary shrink-0" />
                <span>How long it is kept</span>
              </div>
              <p className="text-text-muted leading-relaxed">
                Screenshots are automatically and permanently deleted after <strong>{retentionDays} days</strong> (current company retention policy). Attendance timestamps remain for payroll/records.
              </p>
            </div>
          </div>

          <label className="flex items-start gap-3 p-3.5 rounded-xl border border-primary/25 bg-primary/5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#00c9a7] cursor-pointer"
            />
            <span className="text-xs text-text-base leading-relaxed">
              I have read and understood this notice. I consent to full-screen snapshot capture at Start Work, Break, Resume, and Stop Work while I am actively tracking time.
            </span>
          </label>

          <div className="flex items-center justify-end gap-3 pt-1">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                disabled={submitting}
                className="px-4 py-2.5 rounded-lg border border-black/15 dark:border-white/15 text-xs font-semibold text-text-muted hover:text-text-base transition-colors cursor-pointer"
              >
                Sign Out
              </button>
            )}
            <button
              type="button"
              disabled={!checked || submitting}
              onClick={onAccept}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-[#0a0f1e] font-bold text-xs uppercase tracking-wider hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Recording Consent…</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={15} />
                  <span>I Agree &amp; Continue</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
