export const USAGE_SOURCES = ['desktop', 'cli', 'byok', 'orca', 't3code', 'acp'];

export function normalizeUsageSource(source) {
  return USAGE_SOURCES.includes(source) ? source : 'desktop';
}

export function isByokUsageSource(source) {
  return source === 'byok';
}

export function isHostedUsageSource(source) {
  return source === 'orca' || source === 't3code' || source === 'acp';
}
