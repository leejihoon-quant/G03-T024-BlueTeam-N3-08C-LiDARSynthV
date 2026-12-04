import React, { useCallback, useEffect, useState } from 'react';
import { LandingPage } from './pages/LandingPage';
import { FoxgloveStudio } from './pages/FoxgloveStudio';
import { LaunchVideoPlayer } from './components/LaunchVideoPlayer';
import { AuthScreen } from './components/AuthScreen';
import { useAuth } from './auth';
import type { AppRoute } from './types';

const ROUTE_PATHS: Record<AppRoute, string> = {
  landing: '/',
  studio: '/studio',
  video: '/video',
  login: '/login',
  register: '/register',
};

/** Old links used hash routing (/#/studio): move them to the real path once, keeping ?query. */
function migrateHashUrl() {
  const m = /^#\/?(.*)$/.exec(window.location.hash);
  if (!m) return;
  const path = `/${m[1]}`.replace(/\/+$/, '') || '/';
  window.history.replaceState(null, '', `${path}${window.location.search}`);
}

function currentPath(): string {
  return window.location.pathname.replace(/\/+$/, '').toLowerCase() || '/';
}

function routeFromPath(): AppRoute {
  const p = currentPath();
  if (p === '/studio' || p.startsWith('/studio/')) return 'studio';
  if (p === '/video') return 'video';
  if (p === '/login') return 'login';
  if (p === '/register') return 'register';
  return 'landing';
}

export const App: React.FC = () => {
  const [route, setRoute] = useState<AppRoute>(() => {
    migrateHashUrl();
    return routeFromPath();
  });
  const { status: authStatus } = useAuth();

  useEffect(() => {
    const onPopState = () => setRoute(routeFromPath());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  /** replace = true rewrites the current history entry (redirects), otherwise pushes a new one. */
  const navigate = useCallback((target: AppRoute, opts: { replace?: boolean; path?: string } = {}) => {
    const path = opts.path ?? ROUTE_PATHS[target];
    // keep ?verify= / ?auth_error= when redirecting between the studio and the auth pages
    const search = opts.replace ? window.location.search : '';
    const url = `${path}${search}`;
    if (`${window.location.pathname}${window.location.search}` !== url) {
      if (opts.replace) window.history.replaceState(null, '', url);
      else window.history.pushState(null, '', url);
    }
    setRoute(target);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  // The Studio has a single view (3D Labeling), so every entry point lands on /studio.
  const openStudio = () => navigate('studio');

  // Studio needs a session: guests go to /login; signed-in users never stay on /login or /register.
  useEffect(() => {
    if (route === 'studio' && authStatus === 'guest') navigate('login', { replace: true });
    if ((route === 'login' || route === 'register') && authStatus === 'authenticated') navigate('studio', { replace: true });
  }, [route, authStatus, navigate]);

  if (route === 'video') {
    return (
      <LaunchVideoPlayer
        embedded={false}
        onExit={() => navigate('landing')}
        onLaunchStudio={openStudio}
      />
    );
  }

  if (route === 'studio' || route === 'login' || route === 'register') {
    if (authStatus === 'loading' || (route === 'studio' && authStatus !== 'authenticated')) {
      return <div className="h-screen w-screen bg-[#121619]" aria-busy="true" />;
    }
    if (route === 'login' || route === 'register') {
      return (
        <AuthScreen
          mode={route === 'register' ? 'register' : 'signin'}
          onModeChange={(m) => navigate(m === 'register' ? 'register' : 'login')}
          onBackLanding={() => navigate('landing')}
        />
      );
    }
    return (
      <FoxgloveStudio onBackLanding={() => navigate('landing')} />
    );
  }

  return <LandingPage onOpenStudio={openStudio} onOpenVideo={() => navigate('video')} />;
};

export default App;
