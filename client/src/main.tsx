import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, googleProvider } from './config/firebase';
import LabApp from './labs/LabApp';
import './labs/labs.css';

export function Main() {
  const [user, setUser] = useState<User | null>();
  const [error, setError] = useState(false);
  useEffect(() => onAuthStateChanged(auth, setUser), []);
  if (user) return <LabApp key={user.uid} user={user} logout={() => signOut(auth)} />;
  return (
    <main className="login">
      <span className="mark">M</span>
      <h1>MedVault</h1>
      <p>Keep your blood tests together. Trace every result to the original report.</p>
      {user === null ? (
        <button onClick={() => signInWithPopup(auth, googleProvider).catch(() => setError(true))}>
          Sign in with Google
        </button>
      ) : (
        <p>Checking session…</p>
      )}
      {error && (
        <p role="alert">Sign-in failed. Check your browser permissions and Firebase configuration.</p>
      )}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Main />);
