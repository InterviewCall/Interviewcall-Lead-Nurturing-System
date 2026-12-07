/** The worker writes this key on every heartbeat; the API reports its age on /health. */
export const heartbeatKey = (prefix: string): string =>
    `${prefix}:worker:heartbeat`;

export const HEARTBEAT_EVERY_MS = 60_000;
/** Three missed beats and the key is gone. */
export const HEARTBEAT_TTL_SECONDS = 180;
