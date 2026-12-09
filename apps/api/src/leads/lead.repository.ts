import { Injectable } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import { Channel, EnrollmentStatus, Prisma } from '@app/prisma';
import { asExtra, type LeadChanges } from '@app/common';
import type { LeadFilter, LeadRecord, NewLead } from './types/lead.types.js';

const leadSelect = {
    id: true,
    fullName: true,
    email: true,
    phone: true,
    company: true,
    ctc: true,
    graduationYear: true,
    domain: true,
    extra: true,
    sourceId: true,
    source: { select: { id: true, name: true } },
    createdAt: true,
    updatedAt: true,
} as const satisfies Prisma.LeadSelect;

type LeadRow = Prisma.LeadGetPayload<{ select: typeof leadSelect }>;

const toRecord = (row: LeadRow): LeadRecord => ({
    ...row,
    extra: asExtra(row.extra),
});

/** Thrown by create() when the email is already a lead, so callers never need Prisma error codes. */
export class LeadEmailTakenError extends Error {
    constructor(readonly email: string) {
        super(`A lead with email ${email} already exists`);
        this.name = 'LeadEmailTakenError';
    }
}

@Injectable()
export class LeadRepository {
    constructor(private readonly db: DatabaseService) {}

    async findById(id: number): Promise<LeadRecord | null> {
        const row = await this.db.lead.findUnique({
            where: { id },
            select: leadSelect,
        });
        return row && toRecord(row);
    }

    async findByEmail(email: string): Promise<LeadRecord | null> {
        const row = await this.db.lead.findUnique({
            where: { email },
            select: leadSelect,
        });
        return row && toRecord(row);
    }

    async create(data: NewLead): Promise<LeadRecord> {
        try {
            return toRecord(
                await this.db.lead.create({ data, select: leadSelect }),
            );
        } catch (error) {
            if (
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === 'P2002'
            ) {
                throw new LeadEmailTakenError(data.email);
            }
            throw error;
        }
    }

    async update(id: number, changes: LeadChanges): Promise<LeadRecord> {
        return toRecord(
            await this.db.lead.update({
                where: { id },
                data: changes,
                select: leadSelect,
            }),
        );
    }

    async findPage(
        filter: LeadFilter,
        paging: { skip: number; take: number },
    ): Promise<{ items: LeadRecord[]; total: number }> {
        const where: Prisma.LeadWhereInput = {
            ...(filter.sourceId && { sourceId: filter.sourceId }),
            ...(filter.q && {
                OR: [
                    { fullName: { contains: filter.q } },
                    { email: { contains: filter.q } },
                    { phone: { contains: filter.q } },
                    { company: { contains: filter.q } },
                ],
            }),
        };

        const [rows, total] = await this.db.$transaction([
            this.db.lead.findMany({
                where,
                select: leadSelect,
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                skip: paging.skip,
                take: paging.take,
            }),
            this.db.lead.count({ where }),
        ]);
        return { items: rows.map(toRecord), total };
    }

    /** Which of these leads are in a run that is still going. */
    async withActiveRun(leadIds: number[]): Promise<Set<number>> {
        if (leadIds.length === 0) return new Set();
        const rows = await this.db.enrollment.findMany({
            where: { leadId: { in: leadIds }, status: EnrollmentStatus.ACTIVE },
            select: { leadId: true },
        });
        return new Set(rows.map((row) => row.leadId));
    }

    /** The addresses, out of these, that must not be contacted on this channel. */
    async suppressed(
        channel: Channel,
        addresses: string[],
    ): Promise<Set<string>> {
        if (addresses.length === 0) return new Set();
        const rows = await this.db.suppression.findMany({
            where: { channel, address: { in: addresses } },
            select: { address: true },
        });
        return new Set(rows.map((row) => row.address));
    }
}
