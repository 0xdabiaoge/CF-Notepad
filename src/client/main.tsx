import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';
import { AuthGate } from './auth/AuthScreens';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { NotepadApp } from './app/NotepadApp';
import './styles.css';

function Root() {
  const { loading, user } = useAuth();
  if (loading) return <div className="app-loading"><span className="brand-mark"><span className="loading-dot" /></span><p>正在打开私人工作区</p></div>;
  return user ? <NotepadApp /> : <AuthGate />;
}

createRoot(document.getElementById('root')!).render(<StrictMode><AuthProvider><Root /><Toaster position="bottom-right" richColors closeButton /></AuthProvider></StrictMode>);

