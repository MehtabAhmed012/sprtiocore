/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import path from 'path';
import type { Express, Request, Response } from 'express';
import { OFFICIAL_BLOG_POSTS } from '../src/constants/blogData.ts';

const DEFAULT_PUBLIC_ORIGIN = 'https://www.spatiocore.com';
const FALLBACK_LASTMOD = '2026-12-24';
const SAFE_HOST_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;
const SAFE_SLUG_RE = /^[a-zA-Z0-9_-]{1,128}$/;

interface SitemapEntry {
  locPath: string;
  lastmod: string;
  changefreq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  priority: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isLocalHostname(host: string): boolean {
  const hostname = host.split(':')[0].toLowerCase();
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0' ||
    hostname === '[::1]'
  );
}

function resolveConfiguredOrigin(): string | null {
  const raw = (process.env.APP_URL || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (isLocalHostname(parsed.host)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function resolvePublicOrigin(req: Request): string {
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)
    ?.split(',')[0]
    ?.trim();
  const rawHost = forwardedHost || req.get('host')?.trim() || '';

  if (rawHost && SAFE_HOST_RE.test(rawHost) && !isLocalHostname(rawHost)) {
    const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)
      ?.split(',')[0]
      ?.trim()
      ?.toLowerCase();
    const proto = forwardedProto === 'http' ? 'http' : 'https';
    return `${proto}://${rawHost}`;
  }

  return resolveConfiguredOrigin() || DEFAULT_PUBLIC_ORIGIN;
}

function getFileDateIso(relativePath: string): string {
  try {
    const stat = fs.statSync(path.resolve(process.cwd(), relativePath));
    return stat.mtime.toISOString().slice(0, 10);
  } catch {
    return FALLBACK_LASTMOD;
  }
}

function loadCareerJobIds(): string[] {
  try {
    const jobsPath = path.resolve(process.cwd(), 'src/data/jobs.json');
    const parsed = JSON.parse(fs.readFileSync(jobsPath, 'utf8')) as Array<{ id?: unknown }>;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => (typeof item?.id === 'string' ? item.id.trim() : ''))
      .filter((id) => SAFE_SLUG_RE.test(id));
  } catch {
    return [];
  }
}

function buildSitemapEntries(): SitemapEntry[] {
  const siteMod = getFileDateIso('src/App.tsx');
  const blogMod = getFileDateIso('src/constants/blogData.ts');
  const jobsMod = getFileDateIso('src/data/jobs.json');

  const entries: SitemapEntry[] = [
    { locPath: '/', lastmod: siteMod, changefreq: 'weekly', priority: '1.0' },
    { locPath: '/blog', lastmod: blogMod, changefreq: 'weekly', priority: '0.8' },
  ];

  const seenPaths = new Set<string>(entries.map((e) => e.locPath));

  for (const post of OFFICIAL_BLOG_POSTS) {
    if (post.status !== 'published') continue;
    const slug = typeof post.slug === 'string' ? post.slug.trim() : '';
    if (!SAFE_SLUG_RE.test(slug)) continue;
    const locPath = `/blog/${slug}`;
    if (seenPaths.has(locPath)) continue;
    seenPaths.add(locPath);
    entries.push({ locPath, lastmod: blogMod, changefreq: 'monthly', priority: '0.7' });
  }

  entries.push({ locPath: '/careers', lastmod: jobsMod, changefreq: 'weekly', priority: '0.8' });
  seenPaths.add('/careers');

  for (const jobId of loadCareerJobIds()) {
    const locPath = `/careers/${jobId}`;
    if (seenPaths.has(locPath)) continue;
    seenPaths.add(locPath);
    entries.push({ locPath, lastmod: jobsMod, changefreq: 'weekly', priority: '0.7' });
  }

  for (const legalPath of ['/privacy', '/terms']) {
    if (seenPaths.has(legalPath)) continue;
    seenPaths.add(legalPath);
    entries.push({ locPath: legalPath, lastmod: siteMod, changefreq: 'yearly', priority: '0.3' });
  }

  return entries;
}

export function buildSitemapXml(origin: string): string {
  const entries = buildSitemapEntries();
  const body = entries
    .map(
      (entry) => `  <url>
    <loc>${escapeXml(`${origin}${entry.locPath}`)}</loc>
    <lastmod>${escapeXml(entry.lastmod)}</lastmod>
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

export function buildRobotsTxt(origin: string): string {
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /blog',
    'Allow: /careers',
    'Allow: /privacy',
    'Allow: /terms',
    'Disallow: /admin',
    'Disallow: /tracker-admin',
    'Disallow: /work-tracker',
    'Disallow: /employee',
    'Disallow: /api/',
    'Disallow: /images/default-lander-preview.svg',
    'Disallow: /OfficialPDF/',
    'Disallow: /card/',
    'Disallow: /visiting-card',
    'Disallow: /vcard',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
}

export function registerSeoRoutes(app: Express): void {
  app.get('/sitemap.xml', (req: Request, res: Response) => {
    const origin = resolvePublicOrigin(req);
    const xml = buildSitemapXml(origin);
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.status(200).send(xml);
  });

  app.get('/robots.txt', (req: Request, res: Response) => {
    const origin = resolvePublicOrigin(req);
    const txt = buildRobotsTxt(origin);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.status(200).send(txt);
  });
}
