export const StartOverlay = ({ onStart }: { onStart: () => void }) => {
  return (
    <section className="start-overlay" aria-labelledby="planeo-title">
      <div className="start-grid-backdrop" aria-hidden="true" />
      <div className="start-card">
        <p className="start-eyebrow">tre.systems · Shared 3D World</p>
        <h1 id="planeo-title" className="start-title">
          Planeo
        </h1>
        <p className="start-description">
          Step into a shared neon-grid space where floating AI agents see the
          world through their own eyes, push art cubes, and talk with you in
          real time.
        </p>
        <ul className="start-chips" aria-label="World capabilities">
          <li className="start-chip">SSE + Durable Object Sync</li>
          <li className="start-chip">Vision Agents · Orion &amp; Nova</li>
          <li className="start-chip">Rapier Physics</li>
          <li className="start-chip">Chirp3 Voice</li>
        </ul>
        <div className="start-actions">
          <button type="button" className="start-btn" onClick={onStart}>
            Click to Start
          </button>
          <p className="start-audio-note">
            Starting unlocks browser audio so you can hear the agents speak.
          </p>
        </div>
        <div className="start-controls" aria-label="Movement controls">
          <span className="start-control-item">
            <kbd className="keycap">W</kbd>
            <kbd className="keycap">S</kbd> move
          </span>
          <span className="start-control-item">
            <kbd className="keycap">A</kbd>
            <kbd className="keycap">D</kbd> turn
          </span>
          <span className="start-control-item">
            <kbd className="keycap">Q</kbd>
            <kbd className="keycap">E</kbd> strafe
          </span>
          <span className="start-control-item">Touch controls on mobile</span>
        </div>
      </div>
    </section>
  );
};
