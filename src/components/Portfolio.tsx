import React, { useState, type MouseEvent } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { PORTFOLIO, LIVE_EARTH_ENGINE_APPS, PortfolioItem, LiveAppItem } from '../constants/constants';
import { ExternalLink, Copy, Check, Satellite, Globe, ArrowUpRight, Sparkles } from 'lucide-react';

const categories = ['All', 'Live GEE Apps', 'Flood Mapping', 'LULC', 'Mangrove', 'Geology', 'Health GIS'];

export default function Portfolio() {
  const [filter, setFilter] = useState('All');
  const [copiedLink, setCopiedLink] = useState<string | null>(null);

  const filteredProjects: PortfolioItem[] = filter === 'All' 
    ? PORTFOLIO 
    : filter === 'Live GEE Apps'
    ? PORTFOLIO.filter(p => p.isLiveApp)
    : PORTFOLIO.filter(p => p.category === filter);

  const copyToClipboard = (url: string, title: string, e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(url);
    setCopiedLink(title);
    setTimeout(() => setCopiedLink(null), 2500);
  };

  return (
    <section id="portfolio" className="py-24 bg-bg-base/30 relative">
      {/* Copy Link Toast Notification */}
      {copiedLink && (
        <div className="fixed bottom-6 right-6 z-50 bg-slate-900 text-white dark:bg-primary dark:text-slate-950 px-4 py-3 rounded-xl shadow-2xl border border-primary/40 flex items-center gap-2.5 text-xs font-mono animate-in slide-in-from-bottom-5">
          <Check size={16} />
          <span>Copied link for {copiedLink}</span>
        </div>
      )}

      <div className="max-w-7xl mx-auto px-6">
        {/* Section Header */}
        <div className="flex flex-col mb-12 gap-6">
          <motion.span 
            initial={{ opacity: 0 }}
            whileInView={{ opacity: 1 }}
            className="badge-mono mb-2 inline-block w-fit"
          >
            [ SOCIAL PROOF &amp; LIVE CLOUD PLATFORMS ]
          </motion.span>
          
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-8">
            <div className="max-w-2xl">
              <h2 className="font-display text-4xl md:text-5xl lg:text-6xl font-black mb-6 leading-tight">
                Projects That Define Our Precision — <span className="text-primary">Real Solutions, Real Impact</span>
              </h2>
              <p className="text-lg text-text-muted leading-relaxed">
                Explore our portfolio of GIS, remote sensing, and environmental mapping applications across diverse geographies. Launch our live Google Earth Engine apps directly to analyze real-world telemetry in real time.
              </p>
            </div>
            
            {/* Category Filter Pills */}
            <div className="flex flex-wrap gap-2 h-fit">
              {categories.map((cat) => (
                <button
                  key={cat}
                  onClick={() => setFilter(cat)}
                  className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                    filter === cat 
                    ? 'bg-primary text-[#0a0f1e] shadow-[0_5px_15px_rgba(0,201,167,0.3)]' 
                    : 'bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 hover:border-primary/50 text-text-base'
                  }`}
                >
                  {cat === 'Live GEE Apps' ? '⚡ Live GEE Apps' : cat}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* ============================================================== */}
        {/* FEATURED LIVE GOOGLE EARTH ENGINE APPLICATIONS SHOWCASE BAR */}
        {/* ============================================================== */}
        <div className="mb-16 bg-gradient-to-br from-black/50 via-primary/5 to-black/30 border border-primary/30 rounded-3xl p-6 sm:p-8 backdrop-blur-md relative overflow-hidden shadow-2xl">
          {/* Subtle glow / grid styling */}
          <div className="absolute top-0 right-0 w-96 h-96 bg-primary/10 rounded-full filter blur-3xl pointer-events-none" />
          
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6 pb-6 border-b border-primary/20 relative z-10">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/20 border border-primary/40 text-primary text-xs font-mono font-bold tracking-wider uppercase mb-2">
                <span className="w-2 h-2 rounded-full bg-primary animate-ping" />
                <span>INTERACTIVE CLOUD DEPLOYMENTS</span>
              </div>
              <h3 className="font-display text-2xl sm:text-3xl font-black text-text-base">
                Live Google Earth Engine Applications
              </h3>
              <p className="text-sm text-text-muted mt-1 max-w-2xl">
                Real-time cloud platforms developed and maintained by SpatioCore Tech. Deployed on Google Earth Engine with automated spatial querying, multi-spectral sensor feeds, and interactive map layers.
              </p>
            </div>

            <div className="shrink-0 flex items-center gap-2">
              <span className="text-xs font-mono text-primary font-semibold hidden sm:inline">
                3 Public Systems Online
              </span>
            </div>
          </div>

          {/* Cards for the 3 Earth Engine Applications */}
          <div className="grid md:grid-cols-3 gap-6 relative z-10">
            {LIVE_EARTH_ENGINE_APPS.map((app: LiveAppItem) => (
              <div
                key={app.id}
                className="group relative bg-bg-card/90 hover:bg-bg-card border border-white/10 hover:border-primary/60 rounded-2xl p-6 transition-all duration-300 shadow-lg flex flex-col justify-between gap-5 hover:-translate-y-1"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-primary/15 text-primary border border-primary/30 flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                      {app.badge}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => copyToClipboard(app.url, app.title, e)}
                      className="p-1.5 rounded-lg text-text-muted hover:text-primary hover:bg-white/5 transition-colors cursor-pointer"
                      title="Copy App URL"
                      aria-label={`Copy URL for ${app.title}`}
                    >
                      <Copy size={14} />
                    </button>
                  </div>

                  <h4 className="font-display text-lg font-bold text-text-base group-hover:text-primary transition-colors leading-snug">
                    {app.title}
                  </h4>

                  <p className="text-xs text-text-muted leading-relaxed line-clamp-3">
                    {app.description}
                  </p>

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {app.tags.map((t) => (
                      <span 
                        key={t}
                        className="text-[10px] font-mono px-2 py-0.5 rounded bg-white/5 text-text-muted border border-white/10"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="pt-4 border-t border-white/10 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-primary font-semibold truncate max-w-[150px]">
                    earthengine.app
                  </span>

                  <a
                    href={app.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary/90 text-[#0a0f1e] px-4 py-2 rounded-xl font-bold text-xs uppercase tracking-wider transition-all shadow-md group-hover:shadow-primary/30"
                  >
                    <span>Launch App</span>
                    <ExternalLink size={13} />
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* ============================================================== */}
        {/* COMPREHENSIVE PORTFOLIO GRID */}
        {/* ============================================================== */}
        <motion.div 
          layout
          className="grid sm:grid-cols-2 lg:grid-cols-3 gap-8"
        >
          <AnimatePresence mode="popLayout">
            {filteredProjects.map((project: PortfolioItem) => (
              <motion.div
                key={project.id}
                layout
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                transition={{ duration: 0.4 }}
                onClick={() => {
                  if (project.appUrl) {
                    window.open(project.appUrl, '_blank', 'noopener,noreferrer');
                  }
                }}
                className="group relative aspect-[4/3] rounded-3xl overflow-hidden cursor-pointer shadow-xl border border-white/5 hover:border-primary/40 transition-colors"
                title={project.appUrl ? `Open ${project.title} on Google Earth Engine` : project.title}
              >
                {project.image && project.image.trim() ? (
                  <img 
                    src={project.image} 
                    alt={project.title}
                    className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-110"
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <div className="w-full h-full bg-primary/10 flex items-center justify-center">
                    <span className="text-primary font-mono text-[10px] uppercase font-bold">Project Visual Lost</span>
                  </div>
                )}
                
                {/* Always-Visible Live Badge for Live Apps */}
                {project.isLiveApp && (
                  <div className="absolute top-6 right-6 z-20 px-3 py-1 bg-primary text-[#0a0f1e] font-mono rounded-full text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5 shadow-lg">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#0a0f1e] animate-ping" />
                    Live App
                  </div>
                )}

                {/* Category Badge - Always visible */}
                <div className="absolute top-6 left-6 z-20 px-3 py-1 bg-black/60 backdrop-blur-sm rounded-full text-[10px] font-bold text-white border border-white/10">
                  {project.category}
                </div>

                {/* Hover Overlay */}
                <div className="absolute inset-0 bg-gradient-to-t from-[#0a0f1e] via-[#0a0f1e]/60 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 overflow-hidden z-10 flex flex-col justify-end p-6 sm:p-8">
                  <div className="translate-y-4 group-hover:translate-y-0 transition-transform duration-300 space-y-3">
                    <div className="flex flex-wrap gap-1.5">
                      {project.tags.map(tag => (
                        <span key={tag} className="text-[10px] font-mono font-bold bg-primary text-[#0a0f1e] px-2 py-0.5 rounded">
                          {tag}
                        </span>
                      ))}
                    </div>

                    <h3 className="font-display text-lg sm:text-xl font-bold text-white leading-tight">
                      {project.title}
                    </h3>

                    <p className="text-xs text-slate-300 line-clamp-2 leading-relaxed">
                      {project.description}
                    </p>

                    {project.appUrl ? (
                      <div className="pt-2 flex items-center justify-between gap-3">
                        <a
                          href={project.appUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary/90 text-[#0a0f1e] font-bold px-4 py-2 rounded-xl text-xs uppercase tracking-wider shadow-lg transition-all"
                        >
                          <span>Launch Live App</span>
                          <ExternalLink size={13} />
                        </a>

                        <button
                          type="button"
                          onClick={(e) => copyToClipboard(project.appUrl!, project.title, e)}
                          className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
                          title="Copy direct app URL"
                          aria-label="Copy direct app URL"
                        >
                          <Copy size={14} />
                        </button>
                      </div>
                    ) : (
                      <div className="pt-1 text-xs font-mono text-primary flex items-center gap-1">
                        <span>Enterprise Solution</span>
                      </div>
                    )}
                  </div>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
        </motion.div>
      </div>
    </section>
  );
}
