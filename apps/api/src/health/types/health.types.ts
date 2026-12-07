export interface HealthResponse {
    status: 'ok';
    worker: {
        status: 'up' | 'down';
        /** ISO time of the last heartbeat; null once three have been missed. */
        lastSeenAt: string | null;
    };
}
