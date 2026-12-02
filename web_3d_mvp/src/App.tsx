import React, { useEffect, useState } from 'react';
import { LandingPage } from './pages/LandingPage';
import { FoxgloveStudio } from './pages/FoxgloveStudio';
import { LaunchVideoPlayer } from './components/LaunchVideoPlayer';
import type { AppRoute } from './types';

function routeFromHash(): AppRoute {
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (hash.startsWith('studio')) return 'studio';
  if (hash.startsWith('video')) return 'video';
  return 'landing';
}

export const App: React.FC = () => {
  const [route, setRoute] = useState<AppRoute>(() => routeFromHash());
  const [studioTab, setStudioTab] = useState<'3d' | 'split' | 'json' | 'roi'>('split');

  useEffect(() => {
    const onHashChange = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const navigate = (target: AppRoute) => {
    const targetHash = target === 'landing' ? '#/' : `#/${target}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    setRoute(target);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  if (route === 'video') {
    return (
      <LaunchVideoPlayer
        embedded={false}
        onExit={() => navigate('landing')}
        onLaunchStudio={() => {
          setStudioTab('split');
          navigate('studio');
        }}
      />
    );
  }

  if (route === 'studio') {
    return (
      <FoxgloveStudio
        initialTab={studioTab}
        onBackLanding={() => navigate('landing')}
        onOpenVideo={() => navigate('video')}
      />
    );
  }

  return (
    <LandingPage
      onOpenStudio={(tab = 'split') => {
        setStudioTab(tab);
        navigate('studio');
      }}
      onOpenVideo={() => navigate('video')}
    />
  );
};

export default App;
