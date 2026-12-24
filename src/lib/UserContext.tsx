import React, { createContext, useContext, useEffect, useState } from 'react';
import { User, onAuthStateChanged } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import {
  auth,
  db,
  isRollingSessionExpired,
  logout,
  saveRollingSessionExpiry,
} from './firebase';

interface UserContextType {
  user: User | null;
  role: 'admin' | 'editor' | null;
  loading: boolean;
}

const UserContext = createContext<UserContextType>({ user: null, role: null, loading: true });

export const UserProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<'admin' | 'editor' | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        const isTrackerRoute =
          typeof window !== 'undefined' &&
          (window.location.pathname.startsWith('/tracker-admin') ||
            window.location.pathname.startsWith('/work-tracker'));
        if (!isTrackerRoute) {
          if (isRollingSessionExpired(fbUser.uid)) {
            await logout();
            setUser(null);
            setRole(null);
            setLoading(false);
            return;
          }
          // Reset rolling 7-day login expiry on active non-tracker visit
          saveRollingSessionExpiry(fbUser.uid);
        }
        setUser(fbUser);
        try {
          const roleDoc = await getDoc(doc(db, 'roles', fbUser.uid));
          if (roleDoc.exists()) {
            setRole(roleDoc.data().role);
          } else if (
            fbUser.emailVerified &&
            (fbUser.email?.toLowerCase() === 'spatiocoretech@outlook.com' ||
              fbUser.email?.toLowerCase() === 'mehtabahmed.isb@gmail.com')
          ) {
            setRole('admin');
          } else {
            setRole(null);
          }
        } catch (error) {
          console.error('Error fetching role:', error);
          setRole(null);
        }
      } else {
        setUser(null);
        setRole(null);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  return (
    <UserContext.Provider value={{ user, role, loading }}>
      {children}
    </UserContext.Provider>
  );
};

export const useUser = () => useContext(UserContext);
