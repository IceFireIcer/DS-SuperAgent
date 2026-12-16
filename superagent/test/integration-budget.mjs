// Only scale test deadlines and polling limits. Product timeouts and polling intervals
// are part of the behavior under test, even on slower hosted runners.
export function integrationBudget(local, actions = local * 3) {
  return process.env.GITHUB_ACTIONS === 'true' ? actions : local
}
