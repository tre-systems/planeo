import React, { useEffect, useId, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { fetchAiStatus, verifyOwnerPasscode } from "@/lib/aiClient";
import { useAiControlStore } from "@/stores/aiControlStore";

export const AiAccessModal = () => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const passcodeInputId = useId();
  const byokInputId = useId();

  const {
    isModalOpen,
    authMode,
    serverAiConfigured,
    budget,
    ownerToken,
    byokApiKey,
    setModalOpen,
    setOwnerToken,
    setByokApiKey,
    clearCredentials,
  } = useAiControlStore(
    useShallow((s) => ({
      isModalOpen: s.isModalOpen,
      authMode: s.authMode,
      serverAiConfigured: s.serverAiConfigured,
      budget: s.budget,
      ownerToken: s.ownerToken,
      byokApiKey: s.byokApiKey,
      setModalOpen: s.setModalOpen,
      setOwnerToken: s.setOwnerToken,
      setByokApiKey: s.setByokApiKey,
      clearCredentials: s.clearCredentials,
    })),
  );

  const [passcodeDraft, setPasscodeDraft] = useState("");
  const [byokDraft, setByokDraft] = useState("");
  const [passcodeFeedback, setPasscodeFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [byokFeedback, setByokFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isModalOpen) {
      if (!dialog.open) dialog.showModal();
      void fetchAiStatus();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isModalOpen]);

  const handleClose = () => {
    setPasscodeFeedback(null);
    setByokFeedback(null);
    setModalOpen(false);
  };

  const handlePasscodeSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    const trimmed = passcodeDraft.trim();
    if (!trimmed) return;
    setVerifying(true);
    setPasscodeFeedback(null);
    const verified = await verifyOwnerPasscode(trimmed);
    setVerifying(false);
    if (!verified.ok) {
      setPasscodeFeedback({
        kind: "error",
        text: "Passcode did not match this deployment's access token.",
      });
      return;
    }
    setOwnerToken(trimmed);
    setPasscodeDraft("");
    await fetchAiStatus();
    setPasscodeFeedback({
      kind: "ok",
      text: serverAiConfigured
        ? "Owner access unlocked for this browser tab."
        : "Unlocked, but GOOGLE_AI_API_KEY is not configured on this server.",
    });
  };

  const handleByokSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = byokDraft.trim();
    if (!trimmed) return;
    setByokApiKey(trimmed);
    setByokDraft("");
    await fetchAiStatus();
    setByokFeedback({
      kind: "ok",
      text: "Your Gemini key is active for this tab only (stored in sessionStorage, never saved on the server).",
    });
  };

  const handleClear = async () => {
    clearCredentials();
    setPasscodeFeedback(null);
    setByokFeedback(null);
    await fetchAiStatus();
  };

  const statusLabel =
    authMode === "byok"
      ? "Active · Your Gemini Key (BYOK)"
      : authMode === "owner"
        ? serverAiConfigured
          ? "Active · Owner Unlocked"
          : "Unlocked · Server AI Key Unset"
        : authMode === "open"
          ? serverAiConfigured
            ? "Active · Open Local Mode"
            : "Open Local · No Server AI Key"
          : "Sleeping · Public Sandbox ($0 AI spend)";

  return (
    <dialog
      ref={dialogRef}
      className="ai-dialog"
      aria-labelledby={titleId}
      onClose={handleClose}
      onClick={(event) => {
        // Light-dismiss when clicking the native ::backdrop outside the card.
        if (event.target === dialogRef.current) {
          handleClose();
        }
      }}
    >
      <div className="ai-dialog-card">
        <header className="ai-dialog-header">
          <div>
            <p className="ai-dialog-eyebrow">Cost Protection &amp; Access</p>
            <h2 id={titleId} className="ai-dialog-title">
              AI Agents &amp; Voice
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close AI access settings"
            onClick={handleClose}
          >
            ✕
          </button>
        </header>

        <p className="ai-dialog-copy">
          Continuous vision models are billable, so Orion &amp; Nova stay asleep
          for public sandbox visitors while the 3D world, physics, and live SSE
          sync remain free to explore. Agents also auto-pause after 5 minutes of
          inactivity.
        </p>

        <div className="ai-status-box">
          <span className="ai-status-label">{statusLabel}</span>
          {budget && (
            <p className="ai-budget-line">
              Server budget · AI {budget.aiHourly}/{budget.aiHourlyLimit} hr ·{" "}
              {budget.aiDaily}/{budget.aiDailyLimit} day · TTS{" "}
              {budget.ttsHourly}/{budget.ttsHourlyLimit} hr
            </p>
          )}
        </div>

        <form className="ai-form-section" onSubmit={handleByokSubmit}>
          <label htmlFor={byokInputId} className="ai-field-label">
            Bring Your Own Gemini API Key (recommended for visitors)
          </label>
          <p className="ai-field-hint">
            Uses <code>gemini-3.5-flash-lite</code> with minimal thinking. Kept
            only in this tab&apos;s <code>sessionStorage</code> and forwarded
            per request — never stored or logged server-side.{" "}
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noreferrer"
              className="ai-link"
            >
              Get a free key in Google AI Studio
            </a>
            .
          </p>
          <div className="ai-input-row">
            <input
              id={byokInputId}
              className="chat-input"
              type="password"
              autoComplete="off"
              value={byokDraft}
              onChange={(e) => setByokDraft(e.target.value)}
              placeholder={byokApiKey ? "Key saved in this tab" : "AIza..."}
            />
            <button
              type="submit"
              className="chat-send-btn"
              disabled={!byokDraft.trim()}
            >
              Use Key
            </button>
          </div>
          {byokFeedback && (
            <p
              className={`ai-feedback ai-feedback--${byokFeedback.kind}`}
              role="status"
            >
              {byokFeedback.text}
            </p>
          )}
        </form>

        <form className="ai-form-section" onSubmit={handlePasscodeSubmit}>
          <label htmlFor={passcodeInputId} className="ai-field-label">
            Owner Access Passcode
          </label>
          <p className="ai-field-hint">
            Unlocks server-hosted Gemini &amp; Chirp3-HD voice (subject to
            Durable Object hourly and daily hard caps).
          </p>
          <div className="ai-input-row">
            <input
              id={passcodeInputId}
              className="chat-input"
              type="password"
              autoComplete="off"
              value={passcodeDraft}
              onChange={(e) => setPasscodeDraft(e.target.value)}
              placeholder={
                ownerToken ? "Owner passcode active" : "Enter owner passcode"
              }
            />
            <button
              type="submit"
              className="icon-btn ai-secondary-btn"
              disabled={!passcodeDraft.trim() || verifying}
            >
              {verifying ? "Checking…" : "Unlock"}
            </button>
          </div>
          {passcodeFeedback && (
            <p
              className={`ai-feedback ai-feedback--${passcodeFeedback.kind}`}
              role="status"
            >
              {passcodeFeedback.text}
            </p>
          )}
        </form>

        {(ownerToken || byokApiKey) && (
          <footer className="ai-dialog-footer">
            <button type="button" className="icon-btn" onClick={handleClear}>
              Lock &amp; Clear Session Credentials
            </button>
          </footer>
        )}
      </div>
    </dialog>
  );
};
