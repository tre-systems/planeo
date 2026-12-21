// Pure host-side AI decision pacing & single-flight scheduler.
//
// Prevents overlapping or bursty `/api/ai/decision` requests across multiple
// agents on mount, tab return, unpause, or host handoff:
// - At most ONE vision decision request is in flight at any moment.
// - Consecutive turns across ANY agents are spaced by at least
//   `PER_AGENT_PACE_STEP_MS` (6 s), while each individual agent waits at least
//   `max(12 s, agentCount * 6 s)` between its own turns.
// - Refusals (`rate-limited` / `unauthorized`) back off the refused agent by
//   60 s and hold the global pace gate while status telemetry refreshes.

export const PER_AGENT_PACE_STEP_MS = 6_000;
export const MIN_DECISION_INTERVAL_MS = 12_000;
export const INITIAL_DECISION_LEAD_MS = 2_500;
export const REFUSAL_BACKOFF_MS = 60_000;

export const getDecisionIntervalMs = (agentCount: number): number =>
  Math.max(MIN_DECISION_INTERVAL_MS, agentCount * PER_AGENT_PACE_STEP_MS);

export class AiDecisionScheduler {
  private readonly lastDecisionTime = new Map<string, number>();
  private inFlightAgentId: string | null = null;
  private nextGlobalEligibleAt = 0;

  // Ensure every configured agent has a staggered schedule without overwriting
  // agents that are already tracked.
  syncAgents(agentIds: readonly string[], now: number): void {
    const intervalMs = getDecisionIntervalMs(agentIds.length);
    const count = Math.max(agentIds.length, 1);
    agentIds.forEach((agentId, index) => {
      if (!this.lastDecisionTime.has(agentId)) {
        const staggerMs = (index * intervalMs) / count;
        this.lastDecisionTime.set(
          agentId,
          now - intervalMs + INITIAL_DECISION_LEAD_MS + staggerMs,
        );
      }
    });
    if (this.nextGlobalEligibleAt === 0 && agentIds.length > 0) {
      this.nextGlobalEligibleAt = now + INITIAL_DECISION_LEAD_MS;
    }
  }

  // Re-establish clean stagger whenever this client becomes Host so a returning
  // or promoted tab never bursts all 3 agents on its first frame.
  resetForHostGain(agentIds: readonly string[], now: number): void {
    this.lastDecisionTime.clear();
    this.inFlightAgentId = null;
    this.nextGlobalEligibleAt = now + INITIAL_DECISION_LEAD_MS;
    this.syncAgents(agentIds, now);
  }

  clear(): void {
    this.lastDecisionTime.clear();
    this.inFlightAgentId = null;
    this.nextGlobalEligibleAt = 0;
  }

  isAnyInFlight(): boolean {
    return this.inFlightAgentId !== null;
  }

  getInFlightAgentId(): string | null {
    return this.inFlightAgentId;
  }

  // Pick at most one due, ready agent to fire on this frame (selecting the most
  // overdue agent so round-robin order stays fair after pauses or tab hides).
  pickNextDueAgent(
    agentIds: readonly string[],
    now: number,
    isAgentReady: (agentId: string) => boolean = () => true,
  ): string | null {
    if (this.inFlightAgentId !== null) return null;
    if (agentIds.length === 0) return null;
    if (now < this.nextGlobalEligibleAt) return null;

    const intervalMs = getDecisionIntervalMs(agentIds.length);
    let chosen: string | null = null;
    let oldestLastTime = Number.POSITIVE_INFINITY;

    for (const agentId of agentIds) {
      if (!isAgentReady(agentId)) continue;
      const last = this.lastDecisionTime.get(agentId);
      // Skip agents not yet seeded by syncAgents so an early tick before mount
      // effects can never destroy initial stagger.
      if (last === undefined) continue;
      if (now - last >= intervalMs && last < oldestLastTime) {
        oldestLastTime = last;
        chosen = agentId;
      }
    }

    return chosen;
  }

  markStarted(agentId: string, now: number): void {
    this.inFlightAgentId = agentId;
    this.nextGlobalEligibleAt = Math.max(
      this.nextGlobalEligibleAt,
      now + PER_AGENT_PACE_STEP_MS,
    );
  }

  markCompleted(
    agentId: string,
    now: number,
    options?: { refused?: boolean; dispatched?: boolean },
  ): void {
    if (this.inFlightAgentId === agentId) {
      this.inFlightAgentId = null;
    }
    if (options?.dispatched === false) {
      return;
    }
    const prev = this.lastDecisionTime.get(agentId) ?? 0;
    const nextStamp = options?.refused ? now + REFUSAL_BACKOFF_MS : now;
    this.lastDecisionTime.set(agentId, Math.max(prev, nextStamp));
    if (options?.refused) {
      this.nextGlobalEligibleAt = Math.max(
        this.nextGlobalEligibleAt,
        now + PER_AGENT_PACE_STEP_MS,
      );
    }
  }
}
