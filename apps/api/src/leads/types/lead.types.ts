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

/**
 * Where a lead stands with runs. "completed" and "stopped" mean the lead has been through such a run and is not in
 * one that is still going now; a lead can be both, having been through several.
 */
export const LEAD_RUN_STATUSES = [
    'none',
    'active',
    'completed',
    'stopped',
] as const;
export type LeadRunStatus = (typeof LEAD_RUN_STATUSES)[number];

export interface LeadFilter {
    /** Matches name, email, phone or company. */
    q?: string;
    sourceId?: number;
    runStatus?: LeadRunStatus;
}

/** What an edit changes on a lead. A field that is not here stays as it is. */
export type LeadEdit = Partial<LeadDetails> & { sourceId?: number };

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

export interface UpdateLeadResult {
    lead: LeadRecord;
    activeRun: boolean;
    /** The fields that changed; empty when the edit changed nothing. */
    changed: string[];
    warnings: string[];
    doNotContact: DoNotContact;
}

export interface UpdateLeadResponse {
    lead: LeadResponse;
    changed: string[];
    warnings: string[];
    doNotContact: DoNotContact;
}

export interface CreateLeadResponse {
    outcome: LeadOutcome;
    lead: LeadResponse;
    warnings: string[];
    doNotContact: DoNotContact;
}
