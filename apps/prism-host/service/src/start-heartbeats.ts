/** How often an open event stream gets a heartbeat. */
const HEARTBEAT_MS = 30_000;

/**
 * Calls `sendHeartbeat` every `intervalMs`, so whoever listens to a quiet event stream still hears
 * from the host. `0` sends none. Returns what stops them.
 */
export function startHeartbeats(
  sendHeartbeat: () => void,
  intervalMs: number = HEARTBEAT_MS,
): () => void {
  if (intervalMs <= 0) {
    return () => {
      // None were started.
    };
  }
  const timer = setInterval(sendHeartbeat, intervalMs);
  // Heartbeats alone don't keep the host running.
  timer.unref();
  return () => clearInterval(timer);
}
