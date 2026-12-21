import { describe, expect, it } from "vitest";

import {
  AiDecisionScheduler,
  INITIAL_DECISION_LEAD_MS,
  PER_AGENT_PACE_STEP_MS,
  REFUSAL_BACKOFF_MS,
  getDecisionIntervalMs,
} from "./aiDecisionScheduler";

describe("AiDecisionScheduler", () => {
  const agents = ["ai-agent-1", "ai-agent-2", "ai-agent-3"];

  it("scales per-agent interval to keep global cadence constant as roster grows", () => {
    expect(getDecisionIntervalMs(1)).toBe(12_000);
    expect(getDecisionIntervalMs(2)).toBe(12_000);
    expect(getDecisionIntervalMs(3)).toBe(18_000);
  });

  it("staggers initial turns and enforces single in-flight decision across all agents", () => {
    const scheduler = new AiDecisionScheduler();
    const t0 = 100_000;
    scheduler.resetForHostGain(agents, t0);

    // Nothing fires before initial lead time.
    expect(scheduler.pickNextDueAgent(agents, t0 + 1_000)).toBeNull();

    // First agent fires at t0 + 2.5 s.
    const first = scheduler.pickNextDueAgent(
      agents,
      t0 + INITIAL_DECISION_LEAD_MS,
    );
    expect(first).toBe("ai-agent-1");
    scheduler.markStarted("ai-agent-1", t0 + INITIAL_DECISION_LEAD_MS);

    // While agent-1 is in flight, no other agent may start even after 10 s.
    expect(
      scheduler.pickNextDueAgent(
        agents,
        t0 + INITIAL_DECISION_LEAD_MS + 10_000,
      ),
    ).toBeNull();

    // Complete agent-1 after 3 s -> agent-2 becomes eligible at t0 + 2.5 s + 6 s.
    scheduler.markCompleted(
      "ai-agent-1",
      t0 + INITIAL_DECISION_LEAD_MS + 3_000,
    );
    expect(
      scheduler.pickNextDueAgent(agents, t0 + INITIAL_DECISION_LEAD_MS + 5_999),
    ).toBeNull();
    expect(
      scheduler.pickNextDueAgent(
        agents,
        t0 + INITIAL_DECISION_LEAD_MS + PER_AGENT_PACE_STEP_MS,
      ),
    ).toBe("ai-agent-2");
  });

  it("prevents simultaneous 3-agent bursts after a long pause or hidden tab", () => {
    const scheduler = new AiDecisionScheduler();
    const t0 = 50_000;
    scheduler.resetForHostGain(agents, t0);

    // Tab was hidden for 2 minutes — all 3 agents are now overdue.
    const tReturn = t0 + 120_000;
    const first = scheduler.pickNextDueAgent(agents, tReturn);
    expect(first).toBe("ai-agent-1");
    scheduler.markStarted("ai-agent-1", tReturn);
    scheduler.markCompleted("ai-agent-1", tReturn + 1_500);

    // Immediately after agent-1 finishes, agent-2 and agent-3 must wait for the
    // 6 s global inter-turn spacing instead of bursting together.
    expect(scheduler.pickNextDueAgent(agents, tReturn + 2_000)).toBeNull();

    const second = scheduler.pickNextDueAgent(
      agents,
      tReturn + PER_AGENT_PACE_STEP_MS,
    );
    expect(second).toBe("ai-agent-2");
    scheduler.markStarted("ai-agent-2", tReturn + PER_AGENT_PACE_STEP_MS);
    scheduler.markCompleted(
      "ai-agent-2",
      tReturn + PER_AGENT_PACE_STEP_MS + 1_500,
    );

    const third = scheduler.pickNextDueAgent(
      agents,
      tReturn + PER_AGENT_PACE_STEP_MS * 2,
    );
    expect(third).toBe("ai-agent-3");
  });

  it("skips unready agents without clobbering their staggered schedule", () => {
    const scheduler = new AiDecisionScheduler();
    const t0 = 10_000;
    // Before syncAgents runs, pickNextDueAgent returns null instead of firing everyone.
    expect(scheduler.pickNextDueAgent(agents, t0)).toBeNull();

    scheduler.syncAgents(agents, t0);
    // If agent-1's camera isn't ready yet, skip it cleanly until ready.
    expect(
      scheduler.pickNextDueAgent(
        agents,
        t0 + INITIAL_DECISION_LEAD_MS,
        (id) => id !== "ai-agent-1",
      ),
    ).toBeNull();
    expect(
      scheduler.pickNextDueAgent(
        agents,
        t0 + INITIAL_DECISION_LEAD_MS + 50,
        () => true,
      ),
    ).toBe("ai-agent-1");
  });

  it("backs off refused agents and holds global cadence while status refreshes", () => {
    const scheduler = new AiDecisionScheduler();
    const t0 = 10_000;
    scheduler.resetForHostGain(agents, t0);

    const tFire = t0 + INITIAL_DECISION_LEAD_MS;
    scheduler.markStarted("ai-agent-1", tFire);
    scheduler.markCompleted("ai-agent-1", tFire + 500, { refused: true });

    // Global gate holds for PER_AGENT_PACE_STEP_MS after the refusal.
    expect(scheduler.pickNextDueAgent(agents, tFire + 2_000)).toBeNull();

    // Agent-1 stays backed off for REFUSAL_BACKOFF_MS + interval.
    expect(
      scheduler.pickNextDueAgent(
        ["ai-agent-1"],
        tFire + 500 + REFUSAL_BACKOFF_MS,
      ),
    ).toBeNull();
    expect(
      scheduler.pickNextDueAgent(
        ["ai-agent-1"],
        tFire + 500 + REFUSAL_BACKOFF_MS + getDecisionIntervalMs(1),
      ),
    ).toBe("ai-agent-1");
  });
});
