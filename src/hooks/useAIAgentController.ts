import { useThree } from "@react-three/fiber";
import { useEffect, useRef, useCallback } from "react";
import { PerspectiveCamera, WebGLRenderTarget } from "three";

import type { AIAction, AgentSelfState } from "@/domain/aiAction";
import { WIRE_FORMAT_VERSION, type Vec3 as DomainVec3 } from "@/domain/common";
import {
  ValidatedEyeUpdatePayloadSchema,
  type EyeUpdateType,
} from "@/domain/event";
import {
  AGENT_VIEW_WIDTH as CAPTURE_WIDTH,
  AGENT_VIEW_HEIGHT as CAPTURE_HEIGHT,
} from "@/domain/realtimeConstants";
import { EYE_Y_POSITION, LOCAL_AVATAR_LAYER } from "@/domain/sceneConstants";
import { fetchAiStatus, generateAiActionAndChat } from "@/lib/aiClient";
import { log } from "@/lib/log";
import { roundArray } from "@/lib/utils";
import { useAgentMemoryStore } from "@/stores/agentMemoryStore";
import { isAiLoopAllowed, useAiControlStore } from "@/stores/aiControlStore";
import { useAIVisionStore } from "@/stores/aiVisionStore";
import { useBoxStore } from "@/stores/boxStore";
import { useCommunicationStore } from "@/stores/communicationStore";
import { useEventStore } from "@/stores/eventStore";
import { useEyesStore } from "@/stores/eyesStore";
import { useRawEyeEventStore } from "@/stores/rawEyeEventStore";

import { buildSpatialRadarSummary } from "./agentSpatialContext";
import { captureView } from "./aiAgentCapture";
import { applyAgentAction } from "./aiAgentMovement";

const VISUAL_UPDATE_INTERVAL_MS = 100; // For smoother view updates (~10 FPS)
// Per-turn spacing target across all active agents: 6 s between turns so 2
// agents think every 12 s and 3 agents think every 18 s — keeping per-minute
// free-tier Neuron burn constant as the roster grows.
const PER_AGENT_PACE_STEP_MS = 6_000;
const MIN_DECISION_INTERVAL_MS = 12_000;
const INITIAL_DECISION_LEAD_MS = 2_500;
// Extra wait after the server refuses a decision (unauthorized/over budget):
// refusals are certain to repeat, so back off well past the normal cadence.
const REFUSAL_BACKOFF_MS = 60_000;
const MOVEMENT_DISTANCE_MULTIPLIER = 10;

const getDecisionIntervalMs = (agentCount: number): number =>
  Math.max(MIN_DECISION_INTERVAL_MS, agentCount * PER_AGENT_PACE_STEP_MS);

// Host-only agent vision & decision controller. Returns a `tickAgents(now)`
// callback driven by the single top-level SimulationTick loop instead of
// registering an independent useFrame.
export const useAIAgentController = (myId: string) => {
  const { gl, scene: mainScene } = useThree();
  const agents = useEventStore((s) => s.agents);
  // Only the elected host drives the AI agents (renders their views, requests
  // decisions, and broadcasts movement). Everyone else just watches the agents
  // move via the eyeUpdate events the host posts to the DO. The isConnected
  // gate stops a disconnected ex-host from double-driving on a stale election.
  const isHost = useEventStore((s) => s.isConnected && s.hostId === myId);
  const updateAIAgentTarget = useEyesStore((s) => s.updateAIAgentTarget);
  const setAIAgentView = useAIVisionStore((s) => s.setAIAgentView);

  const aiCameraRefs = useRef<Record<string, PerspectiveCamera>>({});
  const aiRenderTargetRefs = useRef<Record<string, WebGLRenderTarget>>({});

  const lastVisualUpdateTime = useRef<Record<string, number>>({});
  const lastDecisionTime = useRef<Record<string, number>>({});
  const decisionProcessingLock = useRef<Set<string>>(new Set());

  const isHostRef = useRef(isHost);
  isHostRef.current = isHost;
  const agentsRef = useRef(agents);
  agentsRef.current = agents;

  useEffect(() => {
    // Cameras and render targets are only used by the host's capture loop;
    // creating them on viewer clients would waste GPU memory. On host loss
    // the cleanup below disposes them.
    if (!isHost) return;
    agents.forEach((agent, index) => {
      if (!aiCameraRefs.current[agent.id]) {
        const cam = new PerspectiveCamera(
          75,
          CAPTURE_WIDTH / CAPTURE_HEIGHT,
          0.1,
          1000,
        );
        cam.position.y = EYE_Y_POSITION;
        // Enable layer 1 so Orion & Nova see the Host's local avatar eyeball
        // (hidden from the Host's own layer-0 first-person camera).
        cam.layers.enable(LOCAL_AVATAR_LAYER);
        aiCameraRefs.current[agent.id] = cam;
      }
      if (!aiRenderTargetRefs.current[agent.id]) {
        const target = new WebGLRenderTarget(CAPTURE_WIDTH, CAPTURE_HEIGHT);
        target.texture.colorSpace = gl.outputColorSpace;
        aiRenderTargetRefs.current[agent.id] = target;
      }
      // Stagger visual captures and LLM decisions evenly across agents so the
      // first agent speaks quickly (~2.5 s) and subsequent turns alternate.
      if (!lastVisualUpdateTime.current[agent.id]) {
        lastVisualUpdateTime.current[agent.id] =
          Date.now() + Math.random() * VISUAL_UPDATE_INTERVAL_MS;
      }
      if (!lastDecisionTime.current[agent.id]) {
        const intervalMs = getDecisionIntervalMs(agents.length);
        const staggerMs = (index * intervalMs) / Math.max(agents.length, 1);
        lastDecisionTime.current[agent.id] =
          Date.now() - intervalMs + INITIAL_DECISION_LEAD_MS + staggerMs;
      }
    });

    return () => {
      Object.values(aiRenderTargetRefs.current).forEach((target) =>
        target.dispose(),
      );
      aiRenderTargetRefs.current = {};
      aiCameraRefs.current = {};
    };
  }, [agents, gl, isHost]);

  const extractImageDataFromRenderer = useCallback(
    (agentId: string): string | null => {
      const agentState = useEyesStore.getState().managedEyes[agentId];
      const aiCamera = aiCameraRefs.current[agentId];
      const aiRenderTarget = aiRenderTargetRefs.current[agentId];

      if (!agentState || !aiCamera || !aiRenderTarget) {
        log.warn("ai.controller", "Missing render state for extraction", {
          agentId,
        });
        return null;
      }

      aiCamera.position.copy(agentState.position);
      aiCamera.lookAt(agentState.lookAt);

      return captureView(gl, mainScene, aiCamera, aiRenderTarget);
    },
    [gl, mainScene],
  );

  const updateLiveView = useCallback(
    (agentId: string) => {
      const imageDataUrl = extractImageDataFromRenderer(agentId);
      if (imageDataUrl) {
        setAIAgentView(agentId, imageDataUrl);
      }
    },
    [extractImageDataFromRenderer, setAIAgentView],
  );

  const handleAIDecisionAndAction = useCallback(
    async (agentId: string) => {
      if (decisionProcessingLock.current.has(agentId)) return;
      decisionProcessingLock.current.add(agentId);

      try {
        const imageDataUrl = extractImageDataFromRenderer(agentId);
        if (!imageDataUrl) {
          log.warn("ai.controller", "No image data for decision", { agentId });
          return;
        }

        const chatHistory = useCommunicationStore
          .getState()
          .messages.slice(-10);

        // The agent's own situation: pose from the animated eye state, plus
        // its recent actions and rolling long-term memory summary.
        const agentState = useEyesStore.getState().managedEyes[agentId];
        if (!agentState) return; // extractImageDataFromRenderer already checked
        const dirX = agentState.lookAt.x - agentState.position.x;
        const dirZ = agentState.lookAt.z - agentState.position.z;
        const roundedPos = roundArray([
          agentState.position.x,
          agentState.position.z,
        ]) as [number, number];
        const memory = useAgentMemoryStore.getState().getSelfMemory(agentId);
        // Build compact spatial radar from current eyeballs (including human
        // visitors) and art cubes so the agent can turn toward them deliberately.
        const rawEyes = useRawEyeEventStore.getState().eyes;
        const managedEyes = useEyesStore.getState().managedEyes;
        const radarEyes: Array<{
          id: string;
          name?: string | undefined;
          x: number;
          z: number;
        }> = [];
        const seenEyeIds = new Set<string>();
        for (const [id, eye] of Object.entries(managedEyes)) {
          if (eye.status === "disappearing") continue;
          seenEyeIds.add(id);
          radarEyes.push({
            id,
            name: eye.name,
            x: eye.position.x,
            z: eye.position.z,
          });
        }
        for (const [id, eye] of Object.entries(rawEyes)) {
          if (seenEyeIds.has(id) || !eye.p) continue;
          radarEyes.push({ id, name: eye.name, x: eye.p[0], z: eye.p[2] });
        }
        const radarBoxes = Array.from(
          useBoxStore.getState().boxes.values(),
        ).map((box) => ({
          id: box.id,
          color: box.c,
          x: box.currentP.x,
          z: box.currentP.z,
        }));
        const nearbySummary = buildSpatialRadarSummary({
          selfId: agentId,
          position: [agentState.position.x, agentState.position.z],
          lookAt: [agentState.lookAt.x, agentState.lookAt.z],
          eyes: radarEyes,
          boxes: radarBoxes,
        });

        const selfState: AgentSelfState = {
          position: roundedPos,
          headingDeg:
            Math.round(((Math.atan2(dirX, dirZ) * 180) / Math.PI) * 10) / 10,
          lastActions: memory.lastActions,
          ...(memory.memorySummary
            ? { memorySummary: memory.memorySummary }
            : {}),
          ...(memory.currentGoal ? { currentGoal: memory.currentGoal } : {}),
          ...(nearbySummary ? { nearbySummary } : {}),
        };

        log.debug("ai.controller", "Requesting decision", {
          agentId,
          imageBytes: imageDataUrl.length,
        });
        const decision = await generateAiActionAndChat(
          agentId,
          imageDataUrl,
          chatHistory,
          selfState,
        );

        if (!decision.ok) {
          log.warn("ai.controller", "Decision refused/failed", {
            agentId,
            reason: decision.reason,
          });
          // A refusal will keep refusing — stop hammering the billable
          // surface and refresh live status/budget telemetry.
          if (
            decision.reason === "unauthorized" ||
            decision.reason === "rate-limited"
          ) {
            lastDecisionTime.current[agentId] = Date.now() + REFUSAL_BACKOFF_MS;
            void fetchAiStatus();
          }
          return;
        }

        const movementAction: AIAction = decision.value.action;

        // Fold the decision (including "none"), optional note, and active goal
        // into the agent's rolling long-term memory, and sync to EventHub
        // SQLite so memory persists across Host handoffs and empty rooms.
        const updatedMemory = useAgentMemoryStore
          .getState()
          .recordDecision(
            agentId,
            movementAction,
            roundedPos,
            decision.value.memoryNote,
            decision.value.currentGoal,
          );
        useEventStore.getState().sendAgentMemory(agentId, updatedMemory);

        if (movementAction && movementAction.type !== "none") {
          log.debug("ai.controller", "Executing movement", {
            agentId,
            action: movementAction,
          });
          {
            const { position: newPosition, lookAt: newLookAt } =
              applyAgentAction(
                agentState.position,
                agentState.lookAt,
                movementAction,
                MOVEMENT_DISTANCE_MULTIPLIER,
                undefined,
                {
                  selfId: agentId,
                  eyes: radarEyes,
                  boxes: radarBoxes,
                },
              );

            updateAIAgentTarget(agentId, newPosition, newLookAt);

            const eyeUpdatePayload: EyeUpdateType = {
              v: WIRE_FORMAT_VERSION,
              type: "eyeUpdate",
              id: agentId,
              p: roundArray([
                newPosition.x,
                newPosition.y,
                newPosition.z,
              ]) as DomainVec3,
              l: roundArray([
                newLookAt.x,
                newLookAt.y,
                newLookAt.z,
              ]) as DomainVec3,
              t: Date.now(),
            };

            const parsedPayload =
              ValidatedEyeUpdatePayloadSchema.safeParse(eyeUpdatePayload);
            if (!parsedPayload.success) {
              log.error(
                "ai.controller",
                "Invalid eyeUpdate payload before sending",
                {
                  agentId,
                  details: parsedPayload.error.flatten(),
                },
              );
            } else {
              useEventStore.getState().sendEyeUpdate(parsedPayload.data);
            }
          }
        }
      } catch (error) {
        log.error("ai.controller", "Error processing agent decision", {
          agentId,
          error: String(error),
        });
      } finally {
        // max() so a refusal backoff set above isn't clobbered back to now.
        lastDecisionTime.current[agentId] = Math.max(
          lastDecisionTime.current[agentId] ?? 0,
          Date.now(),
        );
        decisionProcessingLock.current.delete(agentId);
      }
    },
    [extractImageDataFromRenderer, updateAIAgentTarget],
  );

  return useCallback(
    (now: number) => {
      const currentAgents = agentsRef.current;
      if (!isHostRef.current || currentAgents.length === 0) return;

      const aiControl = useAiControlStore.getState();
      aiControl.checkIdle(now);
      const tabVisible = typeof document === "undefined" || !document.hidden;
      const allowDecisions =
        tabVisible && isAiLoopAllowed(useAiControlStore.getState());

      for (const agent of currentAgents) {
        if (agent.id === myId) continue;

        // Always render local POV thumbnails on the host (zero API cost).
        if (
          now - (lastVisualUpdateTime.current[agent.id] || 0) >
          VISUAL_UPDATE_INTERVAL_MS
        ) {
          updateLiveView(agent.id);
          lastVisualUpdateTime.current[agent.id] = now;
        }

        const decisionIntervalMs = getDecisionIntervalMs(currentAgents.length);
        if (
          allowDecisions &&
          now - (lastDecisionTime.current[agent.id] || 0) > decisionIntervalMs
        ) {
          if (!decisionProcessingLock.current.has(agent.id)) {
            handleAIDecisionAndAction(agent.id);
          }
        }
      }
    },
    [handleAIDecisionAndAction, myId, updateLiveView],
  );
};
