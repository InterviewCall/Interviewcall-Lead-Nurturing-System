import type { Queue } from 'bullmq';

/**
 * Creates a repeating job, and creates it again after every reconnect,
 * because a Redis that restarted without its data has forgotten it.
 * `upsert` must be safe to repeat, as upsertJobScheduler is.
 */
export async function keepScheduled(
    queue: Queue,
    upsert: () => Promise<unknown>,
    onFailure: (error: Error) => void,
): Promise<void> {
    await upsert();
    queue.getBackend().on('ready', () => {
        upsert().catch(onFailure);
    });
}
