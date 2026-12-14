/**
 * Failed-login limits, kept in memory on each instance.
 *
 * - Per client IP: after PER_IP_MAX failures in WINDOW_MS, that IP can't log in until the window passes.
 * - Per instance: after GLOBAL_MAX failures in WINDOW_MS from any IPs, nobody can log in on that instance
 *   until the window passes. This slows guessing spread over many IPs, at the cost that a sustained attack
 *   also keeps the real user out for a while.
 *
 * While a limit applies even the correct password is refused, so guessing gains nothing.
 */

export const WINDOW_MS = 15 * 60 * 1000;
export const PER_IP_MAX = 5;
export const GLOBAL_MAX = 50;
const MAX_TRACKED_IPS = 10000;

const failuresByIp = new Map<string, number[]>();
let globalFailures: number[] = [];

function recent(times: number[], now: number): number[] {
  return times.filter(t => now - t < WINDOW_MS);
}

/** True if a login attempt from ip must be refused now. */
export function isLoginBlocked(ip: string, now: number = Date.now()): boolean {
  globalFailures = recent(globalFailures, now);
  if (globalFailures.length >= GLOBAL_MAX) return true;
  const ipFailures = recent(failuresByIp.get(ip) || [], now);
  if (ipFailures.length === 0) {
    failuresByIp.delete(ip);
  } else {
    failuresByIp.set(ip, ipFailures);
  }
  return ipFailures.length >= PER_IP_MAX;
}

export function recordLoginFailure(ip: string, now: number = Date.now()): void {
  globalFailures.push(now);
  const ipFailures = recent(failuresByIp.get(ip) || [], now);
  ipFailures.push(now);
  failuresByIp.delete(ip); // re-insert so Map order stays oldest-first
  failuresByIp.set(ip, ipFailures);
  while (failuresByIp.size > MAX_TRACKED_IPS) {
    const oldest = failuresByIp.keys().next().value as string;
    failuresByIp.delete(oldest);
  }
}

export function recordLoginSuccess(ip: string): void {
  failuresByIp.delete(ip);
}

/** For tests. */
export function resetLoginRateLimits(): void {
  failuresByIp.clear();
  globalFailures = [];
}
