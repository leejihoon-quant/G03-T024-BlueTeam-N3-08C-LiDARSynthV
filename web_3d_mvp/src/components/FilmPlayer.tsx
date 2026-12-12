import React from 'react';
import { ArrowLeft } from 'lucide-react';

interface FilmPlayerProps {
  onExit: () => void;
  onLaunchStudio: () => void;
}

/** The launch film itself (film v3.1, 65 s, rendered from the project's own scans, Studio captures and Toronto-3D). */
export const FilmPlayer: React.FC<FilmPlayerProps> = ({ onExit, onLaunchStudio }) => (
  <div style={{ minHeight: '100dvh', background: '#05080b', color: '#f2f4f8', display: 'grid', gridTemplateRows: 'auto 1fr auto',
    fontFamily: '"Geologica", ui-sans-serif, system-ui, sans-serif' }}>
    <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '20px 32px' }}>
      <button type="button" onClick={onExit} style={{ display: 'inline-flex', gap: 8, alignItems: 'center', background: 'none', border: 0,
        color: 'inherit', font: 'inherit', cursor: 'pointer' }}>
        <ArrowLeft size={18} aria-hidden="true" /> Back
      </button>
      <button type="button" onClick={onLaunchStudio} style={{ minHeight: 44, padding: '0 20px', borderRadius: 999, border: 0,
        background: '#00e0ff', color: '#00191e', font: 'inherit', cursor: 'pointer' }}>
        Open the 3D Studio
      </button>
    </header>
    <main style={{ display: 'grid', placeItems: 'center', padding: '0 32px' }}>
      <video src="/landing/v31/synthetic-film.mp4" poster="/landing/v31/synthetic-film-poster.jpg" controls autoPlay playsInline
        style={{ width: '100%', maxWidth: 1400, aspectRatio: '16 / 9', background: '#000', borderRadius: 4 }} />
    </main>
    <footer style={{ padding: '16px 32px 28px', fontSize: 13, color: '#8a9aa6' }}>
      Synthetic, engineering every edge case. City point cloud: Toronto-3D (Tan et al., 2020), CC BY-NC 4.0. Stock footage: Pexels.
    </footer>
  </div>
);
