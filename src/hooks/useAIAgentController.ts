import { useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useCallback } from "react";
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
import { AiDecisionScheduler } from "./aiDecisionScheduler";

const VISUAL_UPDATE_INTERVAL_MS = 100; // For smoother view updates (~10 FPS)
const MOVEMENT_DISTANCE_MULTIPLIER = 10;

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
  const schedulerRef = useRef<AiDecisionScheduler>(new AiDecisionScheduler());
  const hostEpochRef = useRef(0);
  const wasHostRef = useRef(false);

  const isHostRef = useRef(isHost);
  isHostRef.current = isHost;
  const agentsRef = useRef(agents);
  agentsRef.current = agents;

  // Key the camera/render-target lifecycle on stable agent ids so routine
  // `host` handoff/re-sync events with an unchanged roster never dispose and
  // recreate GPU render targets mid-loop.
  const agentIdsKey = useMemo(
    () => agents.map((agent) => agent.id).join(","),
    [agents],
  );

  useEffect(() => {
    hostEpochRef.current += 1;
    // Cameras and render targets are only used by the host's capture loop;
    // creating them on viewer clients would waste GPU memory. On host loss
    // the cleanup below disposes them and invalidates any in-flight responses.
    if (!isHost) {
      wasHostRef.current = false;
      schedulerRef.current.clear();
      return;
    }

    const currentAgents = agentsRef.current;
    const now = Date.now();
    const controllableIds = currentAgents
      .filter((agent) => agent.id !== myId)
      .map((agent) => agent.id);

    currentAgents.forEach((agent) => {
      if (!aiCameraRefs.current[agent.id]) {
        const cam = new PerspectiveCamera(
          75,
          CAPTURE_WIDTH / CAPTURE_HEIGHT,
          0.1,
          1000,
        );
        cam.position.y = EYE_Y_POSITION;
        // Enable layer 1 so Orion, Nova & Vega see the Host's local avatar
        // eyeball (hidden from the Host's own layer-0 first-person camera).
        cam.layers.enable(LOCAL_AVATAR_LAYER);
        aiCameraRefs.current[agent.id] = cam;
      }
      if (!aiRenderTargetRefs.current[agent.id]) {
        const target = new WebGLRenderTarget(CAPTURE_WIDTH, CAPTURE_HEIGHT);
        target.texture.colorSpace = gl.outputColorSpace;
        aiRenderTargetRefs.current[agent.id] = target;
      }
      if (!lastVisualUpdateTime.current[agent.id]) {
        lastVisualUpdateTime.current[agent.id] =
          now + Math.random() * VISUAL_UPDATE_INTERVAL_MS;
      }
    });

    if (!wasHostRef.current) {
      wasHostRef.current = true;
      schedulerRef.current.resetForHostGain(controllableIds, now);
    } else {
      schedulerRef.current.syncAgents(controllableIds, now);
    }

    return () => {
      hostEpochRef.current += 1;
      Object.values(aiRenderTargetRefs.current).forEach((target) =>
        target.dispose(),
      );
      aiRenderTargetRefs.current = {};
      aiCameraRefs.current = {};
    };
  }, [agentIdsKey, gl, isHost, myId]);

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
      if (
        !aiCameraRefs.current[agentId] ||
        !aiRenderTargetRefs.current[agentId]
      )
        return;
      const imageDataUrl = extractImageDataFromRenderer(agentId);
      if (imageDataUrl) {
        setAIAgentView(agentId, imageDataUrl);
      }
    },
    [extractImageDataFromRenderer, setAIAgentView],
  );

  const handleAIDecisionAndAction = useCallback(
    async (agentId: string) => {
      if (schedulerRef.current.isAnyInFlight()) return;
      const startNow = Date.now();
      const requestEpoch = hostEpochRef.current;

      const imageDataUrl = extractImageDataFromRenderer(agentId);
      if (!imageDataUrl) {
        log.warn("ai.controller", "No image data for decision", { agentId });
        return;
      }

      const agentState = useEyesStore.getState().managedEyes[agentId];
      if (!agentState) return;

      schedulerRef.current.markStarted(agentId, startNow);
      let refused = false;

      try {
        const chatHistory = useCommunicationStore
          .getState()
          .messages.slice(-10);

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

        // Ignore stale responses if this tab lost Host or unmounted mid-flight.
        if (!isHostRef.current || hostEpochRef.current !== requestEpoch) {
          return;
        }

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
            refused = true;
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
          const latestAgentState =
            useEyesStore.getState().managedEyes[agentId] ?? agentState;
          const { position: newPosition, lookAt: newLookAt } = applyAgentAction(
            latestAgentState.position,
            latestAgentState.lookAt,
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
      } catch (error) {
        log.error("ai.controller", "Error processing agent decision", {
          agentId,
          error: String(error),
        });
      } finally {
        schedulerRef.current.markCompleted(agentId, Date.now(), {
          refused,
          dispatched: true,
        });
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

      const controllableIds: string[] = [];
      for (const agent of currentAgents) {
        if (agent.id === myId) continue;
        controllableIds.push(agent.id);

        // Always render local POV thumbnails on the host (zero API cost).
        if (
          now - (lastVisualUpdateTime.current[agent.id] || 0) >
          VISUAL_UPDATE_INTERVAL_MS
        ) {
          updateLiveView(agent.id);
          lastVisualUpdateTime.current[agent.id] = now;
        }
      }

      if (!allowDecisions) return;

      const nextAgentId = schedulerRef.current.pickNextDueAgent(
        controllableIds,
        now,
        (id) =>
          Boolean(
            aiCameraRefs.current[id] &&
            aiRenderTargetRefs.current[id] &&
            useEyesStore.getState().managedEyes[id],
          ),
      );
      if (nextAgentId) {
        void handleAIDecisionAndAction(nextAgentId);
      }
    },
    [handleAIDecisionAndAction, myId, updateLiveView],
  );
};
