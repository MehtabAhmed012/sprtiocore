/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { BarChart3, Building2, Users, Clock, Coffee, Filter } from 'lucide-react';
import type {
  AdminEmployeeOverviewDTO,
  AdminLiveStatus,
  AdminReportSessionDTO,
} from '../../types/tracker';
import {
  getDepartmentMeta,
  isOfficialDepartment,
  TRACKER_DEPARTMENTS,
} from '../../constants/departments';
import { formatHumanDuration } from '../../lib/trackerTime';

interface EmployeeMetricRow {
  id: string;
  name: string;
  jobTitle?: string;
  department: string;
  workSeconds: number;
  breakSeconds: number;
  sessionsCount?: number;
  liveStatus?: AdminLiveStatus;
}

interface DepartmentBucket {
  department: string;
  isOfficial: boolean;
  index: number;
  shortLabel: string;
  barColor: string;
  dotColor: string;
  badgeClass: string;
  employeeCount: number;
  workingCount: number;
  onBreakCount: number;
  totalWorkSeconds: number;
  totalBreakSeconds: number;
  employees: EmployeeMetricRow[];
}

interface DepartmentAnalyticsChartsProps {
  mode: 'live' | 'report';
  title: string;
  subtitle: string;
  liveEmployees?: AdminEmployeeOverviewDTO[];
  reportSessions?: AdminReportSessionDTO[];
  onSelectEmployee?: (employeeId: string) => void;
}

function formatHoursShort(seconds: number): string {
  const hrs = seconds / 3600;
  if (seconds === 0) return '0h';
  if (hrs < 0.1) return `${Math.max(1, Math.round(seconds / 60))}m`;
  return `${hrs.toFixed(1)}h`;
}

export default function DepartmentAnalyticsCharts({
  mode,
  title,
  subtitle,
  liveEmployees,
  reportSessions,
  onSelectEmployee,
}: DepartmentAnalyticsChartsProps) {
  const [selectedDepartment, setSelectedDepartment] = useState<string>('all');
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const buckets = useMemo<DepartmentBucket[]>(() => {
    const byEmployee = new Map<string, EmployeeMetricRow>();

    if (mode === 'live' && liveEmployees) {
      for (const row of liveEmployees) {
        const dept = (row.employee.department || '').trim() || 'Unassigned';
        byEmployee.set(row.employee.id, {
          id: row.employee.id,
          name: row.employee.name,
          jobTitle: row.employee.jobTitle,
          department: dept,
          workSeconds: Math.max(0, row.todayWorkSeconds || 0),
          breakSeconds: Math.max(0, row.todayBreakSeconds || 0),
          liveStatus: row.liveStatus,
        });
      }
    } else if (mode === 'report' && reportSessions) {
      for (const s of reportSessions) {
        const dept = (s.department || '').trim() || 'Unassigned';
        const existing = byEmployee.get(s.employeeId);
        if (existing) {
          existing.workSeconds += Math.max(0, s.computedWorkSeconds || 0);
          existing.breakSeconds += Math.max(0, s.computedBreakSeconds || 0);
          existing.sessionsCount = (existing.sessionsCount || 0) + 1;
        } else {
          byEmployee.set(s.employeeId, {
            id: s.employeeId,
            name: s.employeeName,
            department: dept,
            workSeconds: Math.max(0, s.computedWorkSeconds || 0),
            breakSeconds: Math.max(0, s.computedBreakSeconds || 0),
            sessionsCount: 1,
          });
        }
      }
    }

    const map = new Map<string, DepartmentBucket>();
    for (const dept of TRACKER_DEPARTMENTS) {
      const meta = getDepartmentMeta(dept);
      map.set(dept, {
        department: dept,
        isOfficial: true,
        index: meta.index,
        shortLabel: meta.shortLabel,
        barColor: meta.barColor,
        dotColor: meta.dotColor,
        badgeClass: meta.badgeClass,
        employeeCount: 0,
        workingCount: 0,
        onBreakCount: 0,
        totalWorkSeconds: 0,
        totalBreakSeconds: 0,
        employees: [],
      });
    }

    for (const emp of byEmployee.values()) {
      const key = emp.department;
      let bucket = map.get(key);
      if (!bucket) {
        const meta = getDepartmentMeta(key);
        bucket = {
          department: key,
          isOfficial: isOfficialDepartment(key),
          index: meta.index,
          shortLabel: key,
          barColor: meta.barColor,
          dotColor: meta.dotColor,
          badgeClass: meta.badgeClass,
          employeeCount: 0,
          workingCount: 0,
          onBreakCount: 0,
          totalWorkSeconds: 0,
          totalBreakSeconds: 0,
          employees: [],
        };
        map.set(key, bucket);
      }
      bucket.employees.push(emp);
      bucket.employeeCount += 1;
      if (emp.liveStatus === 'working') bucket.workingCount += 1;
      if (emp.liveStatus === 'on_break') bucket.onBreakCount += 1;
      bucket.totalWorkSeconds += emp.workSeconds;
      bucket.totalBreakSeconds += emp.breakSeconds;
    }

    const list = Array.from(map.values()).sort((a, b) => a.index - b.index);
    for (const b of list) {
      b.employees.sort((a, z) => z.workSeconds - a.workSeconds || a.name.localeCompare(z.name));
    }
    return list;
  }, [mode, liveEmployees, reportSessions]);

  const totals = useMemo(() => {
    let staff = 0;
    let work = 0;
    let brk = 0;
    let activeDepts = 0;
    for (const b of buckets) {
      staff += b.employeeCount;
      work += b.totalWorkSeconds;
      brk += b.totalBreakSeconds;
      if (b.employeeCount > 0) activeDepts += 1;
    }
    return { staff, work, brk, activeDepts };
  }, [buckets]);

  const maxDeptCombined = useMemo(() => {
    return Math.max(
      1,
      ...buckets.map((b) => Math.max(b.totalWorkSeconds, b.totalBreakSeconds))
    );
  }, [buckets]);

  const visibleBuckets = useMemo(() => {
    if (selectedDepartment === 'all') {
      return buckets.filter((b) => b.employeeCount > 0);
    }
    return buckets.filter((b) => b.department === selectedDepartment);
  }, [buckets, selectedDepartment]);

  const handleToggleDepartment = (dept: string) => {
    setSelectedDepartment((prev) => (prev === dept ? 'all' : dept));
  };

  return (
    <div className="space-y-6">
      {/* Header + Summary Row */}
      <div className="bg-card-base border border-primary/25 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-black/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <BarChart3 size={16} className="text-primary" />
              <h2 className="font-display text-sm font-bold uppercase tracking-wider text-text-base">
                {title}
              </h2>
            </div>
            <p className="text-xs text-text-muted mt-0.5">{subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 text-text-muted">
              <Building2 size={12} className="text-primary" />
              {totals.activeDepts}/8 Active Depts
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 text-text-muted">
              <Users size={12} className="text-secondary" />
              {totals.staff} Staff
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-primary/10 border border-primary/25 text-primary">
              <Clock size={12} />
              {formatHoursShort(totals.work)} Work
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-accent/10 border border-accent/25 text-accent">
              <Coffee size={12} />
              {formatHoursShort(totals.brk)} Break
            </span>
          </div>
        </div>

        {/* Chart 1: Department Overview Bar Graph (All 8 Departments) */}
        <div className="p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-text-muted">
            <span className="uppercase tracking-wider">
              Hours by Department (click any row to inspect employees)
            </span>
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-primary inline-block" />
                Work Time
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-accent inline-block" />
                Break Time
              </span>
            </div>
          </div>

          <div className="space-y-2.5">
            {buckets.map((bucket) => {
              const workPct = Math.round((bucket.totalWorkSeconds / maxDeptCombined) * 100);
              const breakPct = Math.round((bucket.totalBreakSeconds / maxDeptCombined) * 100);
              const isSelected = selectedDepartment === bucket.department;
              return (
                <button
                  key={bucket.department}
                  type="button"
                  onClick={() => handleToggleDepartment(bucket.department)}
                  className={`w-full text-left rounded-xl p-3 border transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-primary bg-primary/10'
                      : 'border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02] hover:border-primary/40'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: bucket.dotColor }}
                      />
                      <span className="text-xs font-semibold text-text-base truncate">
                        {bucket.isOfficial ? `${bucket.index}. ` : ''}
                        {bucket.department}
                      </span>
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/5 text-text-muted shrink-0">
                        {bucket.employeeCount} {bucket.employeeCount === 1 ? 'emp' : 'emps'}
                      </span>
                      {mode === 'live' && bucket.workingCount > 0 && (
                        <span className="font-mono text-[10px] text-primary shrink-0">
                          ● {bucket.workingCount} live
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums shrink-0">
                      <span className="text-primary">
                        {formatHumanDuration(bucket.totalWorkSeconds)}
                      </span>
                      <span className="text-accent">
                        {formatHumanDuration(bucket.totalBreakSeconds)}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="h-2.5 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${bucket.totalWorkSeconds > 0 ? Math.max(2, workPct) : 0}%`,
                          backgroundColor: bucket.barColor,
                        }}
                      />
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-accent transition-all duration-300"
                        style={{
                          width: `${bucket.totalBreakSeconds > 0 ? Math.max(2, breakPct) : 0}%`,
                        }}
                      />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Chart 2: Department-Wise Employee Breakdown Graphs */}
      <div className="bg-card-base border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-black/10 dark:border-white/10 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Filter size={15} className="text-secondary" />
              <h3 className="font-display text-sm font-bold uppercase tracking-wider text-text-base">
                Department-Wise Employee Graphs
              </h3>
            </div>
            {selectedDepartment !== 'all' && (
              <button
                type="button"
                onClick={() => setSelectedDepartment('all')}
                className="font-mono text-[10px] uppercase tracking-wider text-primary hover:underline cursor-pointer"
              >
                Show All Departments
              </button>
            )}
          </div>

          {/* Department Filter Selector */}
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedDepartment('all')}
              className={`px-2.5 py-1 rounded-lg font-mono text-[10px] uppercase tracking-wider border transition-colors cursor-pointer ${
                selectedDepartment === 'all'
                  ? 'bg-primary text-[#0a0f1e] border-primary font-bold'
                  : 'bg-black/5 dark:bg-white/5 border-black/10 dark:border-white/10 text-text-muted hover:text-text-base'
              }`}
            >
              All ({totals.staff})
            </button>
            {buckets.map((b) => (
              <button
                key={b.department}
                type="button"
                onClick={() => setSelectedDepartment(b.department)}
                className={`px-2.5 py-1 rounded-lg font-mono text-[10px] border transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                  selectedDepartment === b.department
                    ? 'bg-primary text-[#0a0f1e] border-primary font-bold'
                    : 'bg-black/5 dark:bg-white/5 border-black/10 dark:border-white/10 text-text-muted hover:text-text-base'
                }`}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      selectedDepartment === b.department ? '#0a0f1e' : b.dotColor,
                  }}
                />
                <span>
                  {b.isOfficial ? `${b.index}. ${b.shortLabel}` : b.department} ({b.employeeCount})
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="p-5">
          {visibleBuckets.length === 0 ? (
            <div className="py-10 text-center text-xs text-text-muted">
              No employee data recorded for the selected filter yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {visibleBuckets.map((bucket) => {
                const maxEmpMetric = Math.max(
                  1,
                  ...bucket.employees.map((e) => e.workSeconds + e.breakSeconds)
                );
                return (
                  <div
                    key={bucket.department}
                    className="rounded-xl border border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02] overflow-hidden"
                  >
                    <div
                      className="h-1 w-full"
                      style={{ backgroundColor: bucket.barColor }}
                    />
                    <div className="p-4 space-y-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: bucket.dotColor }}
                            />
                            <h4 className="text-xs font-bold text-text-base leading-snug">
                              {bucket.isOfficial ? `${bucket.index}. ` : ''}
                              {bucket.department}
                            </h4>
                          </div>
                          <p className="font-mono text-[10px] text-text-muted mt-0.5">
                            {bucket.employeeCount}{' '}
                            {bucket.employeeCount === 1 ? 'employee' : 'employees'} · Work:{' '}
                            <span className="text-primary">
                              {formatHumanDuration(bucket.totalWorkSeconds)}
                            </span>{' '}
                            · Break:{' '}
                            <span className="text-accent">
                              {formatHumanDuration(bucket.totalBreakSeconds)}
                            </span>
                          </p>
                        </div>
                      </div>

                      {bucket.employees.length === 0 ? (
                        <div className="py-5 text-center text-[11px] text-text-muted border border-dashed border-black/10 dark:border-white/10 rounded-lg">
                          No employees assigned to this department yet.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {bucket.employees.map((emp) => {
                            const combined = emp.workSeconds + emp.breakSeconds;
                            const workWidth =
                              emp.workSeconds > 0
                                ? Math.max(2, Math.round((emp.workSeconds / maxEmpMetric) * 100))
                                : 0;
                            const breakWidth =
                              emp.breakSeconds > 0
                                ? Math.max(2, Math.round((emp.breakSeconds / maxEmpMetric) * 100))
                                : 0;
                            const sharePct =
                              bucket.totalWorkSeconds > 0
                                ? Math.round((emp.workSeconds / bucket.totalWorkSeconds) * 100)
                                : 0;
                            const hoverId = `${bucket.department}:${emp.id}`;
                            const isHovered = hoveredKey === hoverId;

                            return (
                              <div
                                key={emp.id}
                                onMouseEnter={() => setHoveredKey(hoverId)}
                                onMouseLeave={() => setHoveredKey(null)}
                                onClick={() => onSelectEmployee?.(emp.id)}
                                className={`rounded-lg p-2.5 border transition-colors ${
                                  onSelectEmployee ? 'cursor-pointer' : ''
                                } ${
                                  isHovered
                                    ? 'border-primary/45 bg-primary/5'
                                    : 'border-transparent bg-card-base/70'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 mb-1.5">
                                  <div className="flex items-center gap-2 min-w-0">
                                    {emp.liveStatus && (
                                      <span
                                        className={`w-2 h-2 rounded-full shrink-0 ${
                                          emp.liveStatus === 'working'
                                            ? 'bg-primary'
                                            : emp.liveStatus === 'on_break'
                                            ? 'bg-accent'
                                            : 'bg-slate-400'
                                        }`}
                                        title={emp.liveStatus}
                                      />
                                    )}
                                    <span className="text-xs font-semibold text-text-base truncate">
                                      {emp.name}
                                    </span>
                                    {emp.sessionsCount !== undefined && (
                                      <span className="font-mono text-[9px] text-text-muted shrink-0">
                                        {emp.sessionsCount}s
                                      </span>
                                    )}
                                  </div>
                                  <div className="font-mono text-[10px] tabular-nums shrink-0 flex items-center gap-2">
                                    <span className="text-primary">
                                      {formatHoursShort(emp.workSeconds)}
                                    </span>
                                    {emp.breakSeconds > 0 && (
                                      <span className="text-accent">
                                        +{formatHoursShort(emp.breakSeconds)} brk
                                      </span>
                                    )}
                                    <span className="text-text-muted">({sharePct}%)</span>
                                  </div>
                                </div>

                                {/* Stacked Work + Break horizontal bar */}
                                <div className="h-3 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden flex">
                                  <div
                                    className="h-full transition-all duration-300"
                                    style={{
                                      width: `${workWidth}%`,
                                      backgroundColor: bucket.barColor,
                                    }}
                                  />
                                  <div
                                    className="h-full bg-accent transition-all duration-300"
                                    style={{
                                      width: `${breakWidth}%`,
                                    }}
                                  />
                                </div>

                                {isHovered && (
                                  <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-text-muted">
                                    <span>
                                      Work: <strong className="text-primary">{formatHumanDuration(emp.workSeconds)}</strong> · Break:{' '}
                                      <strong className="text-accent">{formatHumanDuration(emp.breakSeconds)}</strong>
                                    </span>
                                    <span>Total: {formatHumanDuration(combined)}</span>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
