import type { LeadRecord, LeadResponse } from './types/lead.types.js';

/** The public shape of a lead: everything but the internal source id, plus whether it is in a run. */
export function toLeadResponse(
    lead: LeadRecord,
    activeRun: boolean,
): LeadResponse {
    const { sourceId: _sourceId, ...rest } = lead;
    return { ...rest, activeRun };
}
