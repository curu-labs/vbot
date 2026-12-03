export const VERIFICATION_AGENT_TYPE = 'verification';
export const EXPLORE_AGENT_TYPE = 'Explore';
export const PLAN_AGENT_TYPE = 'Plan';
export const GENERAL_PURPOSE_AGENT_TYPE = 'general-purpose';

// Built-in agents that run once and return a report — the parent never sends
// follow-up SendMessage requests to continue them.
export const ONE_SHOT_BUILTIN_AGENT_TYPES: ReadonlySet<string> = new Set([
  EXPLORE_AGENT_TYPE,
  PLAN_AGENT_TYPE,
]);
