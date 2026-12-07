const REPEAT_AFTER_MS = 60_000;

/**
 * Redis connections retry by themselves and report every failed attempt.
 * This passes each distinct problem on at most once a minute.
 */
export function throttledErrorReporter(
    report: (message: string) => void,
    now: () => number = Date.now,
) {
    const reportedAt = new Map<string, number>();
    return (error: Error & { code?: string }): void => {
        const message = error.message || error.code || 'connection error';
        const last = reportedAt.get(message);
        if (last !== undefined && now() - last < REPEAT_AFTER_MS) return;
        if (reportedAt.size >= 100) reportedAt.clear();
        reportedAt.set(message, now());
        report(message);
    };
}
