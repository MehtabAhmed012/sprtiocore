import { Linkedin, Mail, Loader2, CheckCircle2, ShieldCheck, Phone, MapPin, Facebook, MessageCircle } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { db, handleFirestoreError, OperationType, loginWithGoogle, logout } from '../lib/firebase';
import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { useUser } from '../lib/UserContext';

export default function Footer() {
  const { user, role } = useUser();
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [subscribed, setSubscribed] = useState(false);

  const handleAdminLogin = async () => {
    try {
      await loginWithGoogle();
    } catch (error) {
      console.error("Login failed", error);
    }
  };

  const handleSubscribe = async (e: FormEvent) => {
    e.preventDefault();
    if (!email) return;
    setLoading(true);

    try {
      await addDoc(collection(db, 'subscriptions'), {
        email,
        createdAt: serverTimestamp()
      });
      setSubscribed(true);
      setEmail('');
      setTimeout(() => setSubscribed(false), 5000);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'subscriptions');
    } finally {
      setLoading(false);
    }
  };

  return (
    <footer className="pt-24 pb-12 bg-bg-base text-text-base border-t border-primary/20 relative overflow-hidden">
      <div className="absolute inset-0 topo-bg opacity-10 pointer-events-none" />
      
      <div className="max-w-7xl mx-auto px-6 relative z-10">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-12 mb-20">
          {/* Col 1 */}
          <div className="space-y-6">
            <Link to="/" className="flex items-center gap-3 group">
              <div className="w-10 h-10 overflow-hidden rounded-lg border border-primary/30 group-hover:border-primary transition-all duration-500 bg-bg-card">
                <img 
                  src="/images/logo.png" 
                  alt="SpatioCore Logo" 
                  className="w-full h-full object-contain p-1 grayscale group-hover:grayscale-0 transition-all duration-700"
                />
              </div>
              <span className="font-display text-xl font-bold tracking-tight text-primary">
                Spatio<span className="text-text-base">Core</span>
              </span>
            </Link>
            <p className="text-sm text-text-base/60 leading-relaxed max-w-xs">
              SpatioCore Tech — Where Earth Data Meets Smart Solutions.
            </p>
            <div className="flex gap-4">
              <a href="https://www.linkedin.com/company/spatiocoretech" target="_blank" rel="noopener noreferrer" className="p-2 bg-black/5 dark:bg-white/5 rounded-lg hover:text-primary transition-colors" title="LinkedIn"><Linkedin size={18} /></a>
              <a href="https://www.facebook.com/spatiocoretech" target="_blank" rel="noopener noreferrer" className="p-2 bg-black/5 dark:bg-white/5 rounded-lg hover:text-primary transition-colors" title="Facebook"><Facebook size={18} /></a>
              <a href="https://wa.me/qr/6LVDIH7IAJ7UB1" target="_blank" rel="noopener noreferrer" className="p-2 bg-black/5 dark:bg-white/5 rounded-lg hover:text-primary transition-colors" title="WhatsApp"><MessageCircle size={18} /></a>
              <a href="mailto:Insights.spatiocoretech@outlook.com" className="p-2 bg-black/5 dark:bg-white/5 rounded-lg hover:text-primary transition-colors" title="Email"><Mail size={18} /></a>
            </div>
          </div>

          {/* Col 2 */}
          <div>
            <h4 className="font-display text-sm font-bold uppercase tracking-widest text-primary mb-8 underline underline-offset-8 decoration-primary/30">
              Quick Links
            </h4>
            <ul className="space-y-4 text-sm text-text-base/60">
              <li><Link to="/brochures" className="hover:text-primary transition-colors">Brochures</Link></li>
              <li><Link to="/profiles" className="hover:text-primary transition-colors">Profiles</Link></li>
              <li><a href="/#about" className="hover:text-primary transition-colors">About Us</a></li>
              <li><a href="/#services" className="hover:text-primary transition-colors">Services</a></li>
              <li><Link to="/blog" className="hover:text-primary transition-colors font-bold text-primary">Blog</Link></li>
              <li><Link to="/careers" className="hover:text-primary transition-colors font-bold text-accent">Careers</Link></li>
              <li><a href="/#contact" className="hover:text-primary transition-colors">Contact</a></li>
            </ul>
          </div>

          {/* Col 3 */}
          <div>
            <h4 className="font-display text-sm font-bold uppercase tracking-widest text-primary mb-8 underline underline-offset-8 decoration-primary/30">
              Contact Us
            </h4>
            <ul className="space-y-4 text-sm text-text-base/60">
              <li className="flex items-start gap-3">
                <Mail size={16} className="text-primary shrink-0 mt-0.5" />
                <a href="mailto:Insights.spatiocoretech@outlook.com" className="hover:text-primary transition-colors break-all">Insights.spatiocoretech@outlook.com</a>
              </li>
              <li className="flex items-start gap-3">
                <Phone size={16} className="text-primary shrink-0 mt-0.5" />
                <a href="tel:+923265702803" className="hover:text-primary transition-colors">+92 326 5702803</a>
              </li>
              <li className="flex items-start gap-3">
                <MapPin size={16} className="text-primary shrink-0 mt-0.5" />
                <span className="leading-relaxed text-xs">
                  Street No. 5, Sector J,<br />
                  Bahria Enclave, Islamabad, Pakistan
                </span>
              </li>
            </ul>
          </div>

          {/* Col 4 */}
          <div>
            <h4 className="font-display text-sm font-bold uppercase tracking-widest text-primary mb-8 underline underline-offset-8 decoration-primary/30">
              Newsletter
            </h4>
            <p className="text-sm text-text-base/60 mb-6">Stay updated with the latest in spatial tech.</p>
            <form onSubmit={handleSubscribe} className="flex flex-col gap-3">
               <input 
                type="email" 
                placeholder="Email Address" 
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-3 text-sm focus:border-primary focus:outline-none w-full" 
               />
               <button 
                type="submit"
                disabled={loading || subscribed}
                className={`bg-primary text-[#0a0f1e] font-bold py-3 rounded-xl hover:bg-primary/90 transition-all flex items-center justify-center gap-2 ${subscribed ? 'bg-success' : ''}`}
               >
                 {loading ? (
                   <Loader2 size={16} className="animate-spin" />
                 ) : subscribed ? (
                    <>Subscribed <CheckCircle2 size={16} /></>
                 ) : (
                    <>Subscribe <Mail size={16} /></>
                 )}
               </button>
            </form>
          </div>
        </div>

        <div className="border-t border-white/5 pt-8 flex flex-col md:flex-row items-center justify-between gap-6 text-[10px] sm:text-xs font-mono uppercase tracking-[0.2em] text-text-base/40">
           <p>© {new Date().getFullYear()} SpatioCore Tech. All Rights Reserved.</p>
           <div className="flex flex-wrap justify-center gap-6 sm:gap-8 items-center">
              <Link to="/work-tracker" className="hover:text-primary transition-colors">Employee Tracker</Link>
              <Link to="/tracker-admin" className="hover:text-primary transition-colors">Tracker Admin</Link>
              <Link to="/privacy" className="hover:text-primary transition-colors">Privacy Policy</Link>
              <Link to="/terms" className="hover:text-primary transition-colors">Terms of Service</Link>
              { /* user ? (
                <div className="flex gap-4 items-center">
                  <Link 
                    to="/admin" 
                    className="text-primary font-bold animate-pulse flex items-center gap-2 hover:opacity-80 transition-all"
                  >
                    <ShieldCheck size={14} /> {role ? `SECURE_${role.toUpperCase()}` : 'OBSERVER_MODE'}
                  </Link>
                  <button 
                    onClick={() => logout()}
                    className="hover:text-primary transition-colors opacity-40 hover:opacity-100"
                  >
                    Logout
                  </button>
                </div>
              ) : (
                <button 
                  onClick={handleAdminLogin}
                  className="hover:text-primary transition-colors flex items-center gap-1 opacity-20 hover:opacity-100"
                >
                  <ShieldCheck size={14} /> Admin Access
                </button>
              ) */}
           </div>
        </div>
      </div>
    </footer>
  );
}
