import React from "react";

interface TouchControlsProps {
  keysRef: React.RefObject<Record<string, boolean>>;
}

const bindKey = (
  keysRef: React.RefObject<Record<string, boolean>>,
  key: string,
) => ({
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    keysRef.current[key] = true;
  },
  onPointerUp: () => {
    keysRef.current[key] = false;
  },
  onPointerCancel: () => {
    keysRef.current[key] = false;
  },
  onPointerLeave: () => {
    keysRef.current[key] = false;
  },
});

export const TouchControls = ({ keysRef }: TouchControlsProps) => (
  <div className="touch-controls" role="group" aria-label="Movement controls">
    <div className="touch-row">
      <button
        type="button"
        className="touch-btn"
        aria-label="Move forward"
        {...bindKey(keysRef, "w")}
      >
        ↑
      </button>
    </div>
    <div className="touch-row">
      <button
        type="button"
        className="touch-btn"
        aria-label="Turn left"
        {...bindKey(keysRef, "a")}
      >
        ↶
      </button>
      <button
        type="button"
        className="touch-btn"
        aria-label="Move backward"
        {...bindKey(keysRef, "s")}
      >
        ↓
      </button>
      <button
        type="button"
        className="touch-btn"
        aria-label="Turn right"
        {...bindKey(keysRef, "d")}
      >
        ↷
      </button>
    </div>
  </div>
);
