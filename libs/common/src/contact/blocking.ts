export type ContactChannel = 'EMAIL' | 'WHATSAPP';

export interface SuppressionEntry {
    channel: ContactChannel;
    reason: 'UNSUBSCRIBED' | 'COMPLAINED' | 'HARD_BOUNCE' | 'MANUAL';
}

/**
 * Which channels a person may not be contacted on, given every do-not-contact entry that matches their email
 * or phone. Someone who unsubscribes or complains on either channel is blocked on both; a bounced address or a
 * manual entry only blocks the channel it was recorded for.
 */
export function blockedChannels(
    entries: readonly SuppressionEntry[],
): Record<ContactChannel, boolean> {
    const blocked = { EMAIL: false, WHATSAPP: false };
    for (const entry of entries) {
        if (entry.reason === 'UNSUBSCRIBED' || entry.reason === 'COMPLAINED') {
            blocked.EMAIL = true;
            blocked.WHATSAPP = true;
        } else {
            blocked[entry.channel] = true;
        }
    }
    return blocked;
}
