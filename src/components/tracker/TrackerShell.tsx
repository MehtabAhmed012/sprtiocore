/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sun, Moon, Clock, LogOut, ArrowLeft } from 'lucide-react';
import { useTheme } from '../ThemeContext';
import { PKT_TIMEZONE } from '../../lib/trackerTime';

interface TrackerShellProps {
  title: string;
  subtitle: string;
  badgeText: string;
  serverOffsetMs?: number;
  userLabel?: string | null;
  onLogout?: () => void;
  rightSlot?: React.ReactNode;
  children: React.ReactNode;
}

const PKT_CLOCK_FORMATTER = new Intl.DateTimeFormat('en-PK', {
  timeZone: PKT_TIMEZONE,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

function formatLivePktClock(serverOffsetMs: number): string {
  return PKT_CLOCK_FORMATTER.format(new Date(Date.now() + serverOffsetMs));
}

function LivePktClock({ serverOffsetMs }: { serverOffsetMs: number }) {
  const [pktClock, setPktClock] = useState<string>(() => formatLivePktClock(serverOffsetMs));

  useEffect(() => {
    setPktClock(formatLivePktClock(serverOffsetMs));
    const id = window.setInterval(() => {
      setPktClock(formatLivePktClock(serverOffsetMs));
    }, 1000);
    return () => window.clearInterval(id);
  }, [serverOffsetMs]);

  return <span className="whitespace-nowrap tabular-nums">{pktClock} PKT</span>;
}

export default function TrackerShell({
  title,
  subtitle,
  badgeText,
  serverOffsetMs = 0,
  userLabel,
  onLogout,
  rightSlot,
  children,
}: TrackerShellProps) {
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="min-h-screen bg-bg-base text-text-base flex flex-col relative overflow-x-hidden transition-colors">
      <div className="fixed inset-0 topo-bg opacity-15 pointer-events-none" />

      {/* Top Bar */}
      <header className="sticky top-0 z-40 border-b border-primary/20 bg-bg-base/90 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link to="/" className="flex items-center gap-2.5 group shrink-0" title="SpatioCore Tech Home">
              <div className="w-9 h-9 rounded-lg border border-primary/30 bg-card-base overflow-hidden p-1 group-hover:border-primary transition-colors">
                <img src="/images/logo.png" alt="SpatioCore Tech" decoding="async" className="w-full h-full object-contain" />
              </div>
              <span className="font-display text-base sm:text-lg font-black tracking-[2px] uppercase leading-none hidden sm:inline">
                SPATIO<span className="text-primary">CORE</span>
              </span>
            </Link>
            <span className="hidden md:inline-block h-5 w-px bg-primary/20" />
            <span className="font-mono text-[10px] tracking-[2px] uppercase text-primary border border-primary/25 bg-primary/10 px-2.5 py-1 rounded truncate">
              {badgeText}
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {/* Live Pakistan Server Time */}
            <div className="hidden sm:flex items-center gap-1.5 font-mono text-[11px] text-text-muted border border-black/10 dark:border-white/10 bg-black/5 dark:bg-white/5 px-2.5 py-1.5 rounded-lg">
              <Clock size={13} className="text-primary shrink-0" />
              <LivePktClock serverOffsetMs={serverOffsetMs} />
            </div>

            {rightSlot}

            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-lg border border-black/10 dark:border-white/10 hover:border-primary/40 hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer"
              aria-label="Toggle color theme"
            >
              {theme === 'dark' ? (
                <Sun size={17} className="text-primary" />
              ) : (
                <Moon size={17} className="text-primary" />
              )}
            </button>

            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20 font-mono text-[11px] uppercase tracking-wider transition-colors cursor-pointer"
              >
                <LogOut size={13} />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Page Title Row */}
      <div className="relative z-10 max-w-7xl w-full mx-auto px-4 sm:px-6 pt-6 sm:pt-8 pb-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-black/10 dark:border-white/10 pb-5">
          <div>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 font-mono text-[11px] text-text-muted hover:text-primary transition-colors mb-2"
            >
              <ArrowLeft size={12} /> Back to SpatioCore Tech
            </Link>
            <h1 className="font-display text-2xl sm:text-3xl font-black tracking-tight text-text-base uppercase">
              {title}
            </h1>
            <p className="text-xs sm:text-sm text-text-muted mt-1 max-w-2xl">{subtitle}</p>
          </div>
          {userLabel && (
            <div className="font-mono text-xs text-text-muted bg-card-base border border-primary/20 px-3 py-2 rounded-lg shrink-0">
              {userLabel}
            </div>
          )}
        </div>
      </div>

      {/* Main Content */}
      <main className="relative z-10 flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 pb-12">
        {children}
      </main>

      <footer className="relative z-10 border-t border-black/10 dark:border-white/10 py-4 text-center font-mono text-[10px] tracking-widest uppercase text-text-muted">
        All timestamps recorded on server · Displayed in Pakistan Standard Time (PKT, UTC+5)
      </footer>
    </div>
  );
}
