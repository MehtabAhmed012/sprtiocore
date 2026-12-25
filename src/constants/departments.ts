/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const TRACKER_DEPARTMENTS = [
  'Human Resources & Administration',
  'Technical Support (IT, and All Others)',
  'Corporate Relations & Outreach',
  'Business Development, Partnerships & Marketing',
  'Finance & Accounts',
  'Health, Safety & Risk Management',
  'Environmental Consulting & Sustainability',
  'Geospatial Technology & Remote Sensing',
] as const;

export type TrackerDepartment = (typeof TRACKER_DEPARTMENTS)[number];

export const DEFAULT_TRACKER_DEPARTMENT: TrackerDepartment =
  'Geospatial Technology & Remote Sensing';

export interface DepartmentStyleMeta {
  index: number;
  shortLabel: string;
  barColor: string;
  badgeClass: string;
  dotColor: string;
}

export const DEPARTMENT_META: Record<TrackerDepartment, DepartmentStyleMeta> = {
  'Human Resources & Administration': {
    index: 1,
    shortLabel: 'HR & Admin',
    barColor: '#38bdf8',
    badgeClass: 'bg-sky-500/10 text-sky-400 border-sky-500/30',
    dotColor: '#38bdf8',
  },
  'Technical Support (IT, and All Others)': {
    index: 2,
    shortLabel: 'Tech Support / IT',
    barColor: '#818cf8',
    badgeClass: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/30',
    dotColor: '#818cf8',
  },
  'Corporate Relations & Outreach': {
    index: 3,
    shortLabel: 'Corp Relations',
    barColor: '#c084fc',
    badgeClass: 'bg-purple-500/10 text-purple-400 border-purple-500/30',
    dotColor: '#c084fc',
  },
  'Business Development, Partnerships & Marketing': {
    index: 4,
    shortLabel: 'BD & Marketing',
    barColor: '#f472b6',
    badgeClass: 'bg-pink-500/10 text-pink-400 border-pink-500/30',
    dotColor: '#f472b6',
  },
  'Finance & Accounts': {
    index: 5,
    shortLabel: 'Finance',
    barColor: '#f4a623',
    badgeClass: 'bg-amber-500/10 text-amber-400 border-amber-500/30',
    dotColor: '#f4a623',
  },
  'Health, Safety & Risk Management': {
    index: 6,
    shortLabel: 'HS&R Mgmt',
    barColor: '#fb7185',
    badgeClass: 'bg-rose-500/10 text-rose-400 border-rose-500/30',
    dotColor: '#fb7185',
  },
  'Environmental Consulting & Sustainability': {
    index: 7,
    shortLabel: 'Environmental',
    barColor: '#34d399',
    badgeClass: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
    dotColor: '#34d399',
  },
  'Geospatial Technology & Remote Sensing': {
    index: 8,
    shortLabel: 'Geospatial & RS',
    barColor: '#00c9a7',
    badgeClass: 'bg-primary/15 text-primary border-primary/35',
    dotColor: '#00c9a7',
  },
};

export const LEGACY_DEPARTMENT_STYLE: DepartmentStyleMeta = {
  index: 99,
  shortLabel: 'Other / Legacy',
  barColor: '#94a3b8',
  badgeClass: 'bg-slate-500/10 text-slate-400 border-slate-500/30',
  dotColor: '#94a3b8',
};

export function isOfficialDepartment(value?: string | null): value is TrackerDepartment {
  if (!value) return false;
  return (TRACKER_DEPARTMENTS as readonly string[]).includes(value.trim());
}

export function getDepartmentMeta(department?: string | null): DepartmentStyleMeta {
  const clean = (department || '').trim();
  if (isOfficialDepartment(clean)) {
    return DEPARTMENT_META[clean];
  }
  return LEGACY_DEPARTMENT_STYLE;
}

export function getDepartmentOptionsWithCurrent(current?: string | null): string[] {
  const clean = (current || '').trim();
  if (clean && !isOfficialDepartment(clean)) {
    return [clean, ...TRACKER_DEPARTMENTS];
  }
  return [...TRACKER_DEPARTMENTS];
}
