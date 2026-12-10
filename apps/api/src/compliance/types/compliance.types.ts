import type { Channel, SuppressionReason } from '@app/prisma';

export interface SuppressionView {
    id: number;
    channel: Channel;
    address: string;
    reason: SuppressionReason;
    note: string | null;
    createdAt: Date;
    /** The person who added it, or null when it came from a bounce, a complaint or the person's own unsubscribe. */
    createdBy: { id: number; fullName: string } | null;
    /** The lead this address belongs to, when there is one. */
    lead: { id: number; fullName: string } | null;
}

export interface ListSuppressionsQuery {
    page: number;
    pageSize: number;
    q?: string | undefined;
    reason?: SuppressionReason | undefined;
    channel?: Channel | undefined;
}

export interface AddSuppressionInput {
    channel: Channel;
    address: string;
    reason: 'UNSUBSCRIBED' | 'MANUAL';
    note?: string | null | undefined;
}

export interface AddSuppressionResult {
    entry: SuppressionView;
    /** False when the address was already on the list. */
    added: boolean;
    stoppedEnrollments: number;
    cancelledMessages: number;
}
