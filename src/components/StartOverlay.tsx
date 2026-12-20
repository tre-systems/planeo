import React, { useId, useState } from "react";

import { MAX_DISPLAY_NAME_LENGTH } from "@/lib/eyeAppearance";

interface StartOverlayProps {
  initialName: string;
  placeholderId: string;
  onStart: (chosenName: string) => void;
}

export const StartOverlay = ({
  initialName,
  placeholderId,
  onStart,
}: StartOverlayProps) => {
  const [nameDraft, setNameDraft] = useState(initialName);
  const nameInputId = useId();

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onStart(nameDraft);
  };

  return (
    <section className="start-overlay" aria-labelledby="planeo-title">
      <div className="start-grid-backdrop" aria-hidden="true" />
      <div className="start-card">
        <p className="start-eyebrow">tre.systems · Shared 3D World</p>
        <h1 id="planeo-title" className="start-title">
          Planeo
        </h1>
        <p className="start-description">
          Step into a shared neon-grid space where floating AI agents and human
          visitors see each other through their own eyes, push art cubes, and
          talk in real time.
        </p>
        <ul className="start-chips" aria-label="World capabilities">
          <li className="start-chip">WebSockets + Hibernating DO</li>
          <li className="start-chip">Workers AI · Gemma 4</li>
          <li className="start-chip">Rapier Physics</li>
          <li className="start-chip">Shared Eyeball Presence</li>
        </ul>
        <form className="start-actions" onSubmit={handleSubmit}>
          <div className="start-name-field">
            <label htmlFor={nameInputId} className="start-name-label">
              Nickname <span className="start-name-optional">(optional)</span>
            </label>
            <input
              id={nameInputId}
              className="chat-input start-name-input"
              type="text"
              maxLength={MAX_DISPLAY_NAME_LENGTH}
              autoComplete="nickname"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder={`Anonymous (${placeholderId})`}
            />
          </div>
          <button type="submit" className="start-btn">
            Click to Start
          </button>
          <p className="start-audio-note">
            Starting enters the shared world as an eyeball and unlocks browser
            audio so you can hear the agents speak.
          </p>
        </form>
        <div className="start-controls" aria-label="Movement controls">
          <span className="start-control-item">
            <kbd className="keycap">Drag</kbd> look
          </span>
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
