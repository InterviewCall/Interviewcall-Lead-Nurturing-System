import { blockedChannels, type SuppressionEntry } from '@app/common';

/**
 * Which emails and phone numbers of an upload are on the do-not-contact list, by the rule the sender uses:
 * someone who unsubscribed or complained on one channel is blocked on both, even when only one of their
 * addresses is on the list. A bounced address or a manual entry blocks only its own channel.
 */
export function blockedAddresses(
    people: readonly { email: string; phone: string | null }[],
    onEmail: ReadonlyMap<string, readonly SuppressionEntry[]>,
    onPhone: ReadonlyMap<string, readonly SuppressionEntry[]>,
): { emails: Set<string>; phones: Set<string> } {
    const emails = new Set<string>();
    const phones = new Set<string>();
    for (const { email, phone } of people) {
        const blocked = blockedChannels([
            ...(onEmail.get(email) ?? []),
            ...(phone ? (onPhone.get(phone) ?? []) : []),
        ]);
        if (blocked.EMAIL) emails.add(email);
        if (phone && blocked.WHATSAPP) phones.add(phone);
    }
    return { emails, phones };
}
