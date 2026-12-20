import React, { useEffect, useId, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  fetchAiStatus,
  gatherWorld,
  verifyOwnerPasscode,
} from "@/lib/aiClient";
import {
  isServerBudgetExhausted,
  useAiControlStore,
} from "@/stores/aiControlStore";

export const AiAccessModal = () => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const passcodeInputId = useId();
  const byokInputId = useId();

  const {
    isModalOpen,
    authMode,
    serverAiConfigured,
    activeProvider,
    activeModel,
    ttsModel,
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
      activeProvider: s.activeProvider,
      activeModel: s.activeModel,
      ttsModel: s.ttsModel,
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
  const [gathering, setGathering] = useState(false);
  const [gatherFeedback, setGatherFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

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
    setGatherFeedback(null);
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
    const updated = await fetchAiStatus();
    setPasscodeFeedback({
      kind: "ok",
      text: updated?.serverAiConfigured
        ? "Owner access unlocked for this browser tab."
        : "Unlocked, but no server AI provider is active in this environment.",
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
    setGatherFeedback(null);
    await fetchAiStatus();
  };

  const handleGatherWorld = async () => {
    setGathering(true);
    setGatherFeedback(null);
    const result = await gatherWorld();
    setGathering(false);
    setGatherFeedback(
      result.ok
        ? {
            kind: "ok",
            text: `Gathered ${result.boxes} cubes and ${result.agents} agents back to the gallery center.`,
          }
        : {
            kind: "error",
            text: "Owner authorization is required to reset world positions.",
          },
    );
  };

  const budgetExhausted =
    authMode !== "byok" && isServerBudgetExhausted(budget);

  const statusLabel =
    authMode === "byok"
      ? "Active · Your Gemini Key (BYOK)"
      : budgetExhausted
        ? "Paused · Daily Free-Tier Cap Reached"
        : authMode === "free-tier"
          ? serverAiConfigured
            ? "Active · Free Tier (Workers AI Gemma 4)"
            : "Sleeping · Workers AI Unavailable Locally"
          : authMode === "owner"
            ? serverAiConfigured
              ? activeProvider === "gemini"
                ? "Active · Owner Unlocked (Gemini)"
                : "Active · Owner Unlocked (Workers AI)"
              : "Unlocked · No Server AI Provider Active"
            : authMode === "open"
              ? serverAiConfigured
                ? "Active · Open Local Mode"
                : "Open Local · No Server AI Provider"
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
          Public sessions run on Cloudflare Workers AI{" "}
          <code>@cf/google/gemma-4-26b-a4b-it</code> for agent vision/chat and{" "}
          <code>@cf/deepgram/aura-1</code> for shared agent speech — synthesized
          once globally per message in the Durable Object and shared across all
          viewers inside a strict combined daily ceiling (capped well below the
          10,000 free Neurons/day tier), with 3-minute idle and hidden-tab
          auto-pause.
        </p>

        <div className="ai-status-box">
          <span className="ai-status-label">{statusLabel}</span>
          {activeModel && (
            <p className="ai-budget-line">
              Vision/Chat · <code>{activeModel}</code>
              {ttsModel ? (
                <>
                  {" "}
                  · Voice · <code>{ttsModel}</code>
                </>
              ) : null}
            </p>
          )}
          {budget && (
            <p className="ai-budget-line">
              Free-tier budget · AI {budget.aiHourly ?? 0}/
              {budget.aiHourlyLimit ?? 0} hr · Voice {budget.ttsHourly ?? 0}/
              {budget.ttsHourlyLimit ?? 0} hr ·{" "}
              {(budget.aiNeuronsDaily ?? 0).toLocaleString()}/
              {(budget.aiNeuronsDailyLimit ?? 0).toLocaleString()} Neurons/24h
            </p>
          )}
        </div>

        <form className="ai-form-section" onSubmit={handleByokSubmit}>
          <label htmlFor={byokInputId} className="ai-field-label">
            Bring Your Own Gemini API Key (optional upgrade / cap overflow)
          </label>
          <p className="ai-field-hint">
            Switches this tab to <code>gemini-3.5-flash-lite</code> with minimal
            thinking and bypasses the shared free-tier cap. Kept only in{" "}
            <code>sessionStorage</code> and forwarded per request — never stored
            or logged server-side.{" "}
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
            Unlocks server-hosted Gemini when configured (subject to Durable
            Object hourly and daily hard caps).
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

        {(authMode === "owner" || authMode === "open") && (
          <div className="ai-form-section">
            <span className="ai-field-label">Owner World Controls</span>
            <p className="ai-field-hint">
              Pull drifted art cubes and AI agents back to the gallery center
              while preserving chat history and agent memories.
            </p>
            <div className="ai-input-row">
              <button
                type="button"
                className="icon-btn ai-secondary-btn"
                disabled={gathering}
                onClick={handleGatherWorld}
              >
                {gathering ? "Gathering…" : "Gather Cubes & Agents"}
              </button>
            </div>
            {gatherFeedback && (
              <p
                className={`ai-feedback ai-feedback--${gatherFeedback.kind}`}
                role="status"
              >
                {gatherFeedback.text}
              </p>
            )}
          </div>
        )}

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
