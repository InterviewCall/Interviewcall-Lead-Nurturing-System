import type { LeadDetails, LeadExtra } from '@app/common';

/** A lead as stored, with the name of where it came from. */
export interface LeadRecord extends LeadDetails {
    id: number;
    sourceId: number;
    source: { id: number; name: string };
    extra: LeadExtra | null;
    createdAt: Date;
    updatedAt: Date;
}

export interface NewLead extends LeadDetails {
    sourceId: number;
}

export interface LeadFilter {
    /** Matches name, email, phone or company. */
    q?: string;
    sourceId?: number;
}

/** What happened to the lead the form described. */
export type LeadOutcome = 'NEW' | 'UPDATE' | 'IN_ACTIVE_RUN';

export interface DoNotContact {
    email: boolean;
    whatsapp: boolean;
}

export interface CreateLeadResult {
    outcome: LeadOutcome;
    lead: LeadRecord;
    activeRun: boolean;
    warnings: string[];
    doNotContact: DoNotContact;
}

/** The public shape of a lead in API responses. */
export interface LeadResponse extends Omit<LeadRecord, 'sourceId'> {
    activeRun: boolean;
}

export interface CreateLeadResponse {
    outcome: LeadOutcome;
    lead: LeadResponse;
    warnings: string[];
    doNotContact: DoNotContact;
}
