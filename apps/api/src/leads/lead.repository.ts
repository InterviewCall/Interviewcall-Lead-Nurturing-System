import { Injectable } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import { Channel, EnrollmentStatus, Prisma } from '@app/prisma';
import { asExtra, type LeadChanges, type SuppressionEntry } from '@app/common';
import type {
    LeadEdit,
    LeadFilter,
    LeadRecord,
    LeadRunStatus,
    NewLead,
} from './types/lead.types.js';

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

/** Thrown by remove() when the lead is in a run that is still going. */
export class LeadInRunError extends Error {
    constructor(readonly leadId: number) {
        super(`Lead ${leadId} is in a run that is still going`);
        this.name = 'LeadInRunError';
    }
}

/** Thrown by create() and update() when the email is already a lead, so callers never need Prisma error codes. */
export class LeadEmailTakenError extends Error {
    constructor(readonly email: string) {
        super(`A lead with email ${email} already exists`);
        this.name = 'LeadEmailTakenError';
    }
}

/** Where a lead stands with runs, as a database condition. */
const RUN_STATUS_WHERE: Record<LeadRunStatus, Prisma.LeadWhereInput> = {
    none: { enrollments: { none: {} } },
    active: { enrollments: { some: { status: EnrollmentStatus.ACTIVE } } },
    completed: {
        enrollments: {
            some: { status: EnrollmentStatus.COMPLETED },
            none: { status: EnrollmentStatus.ACTIVE },
        },
    },
    stopped: {
        enrollments: {
            some: { status: EnrollmentStatus.STOPPED },
            none: { status: EnrollmentStatus.ACTIVE },
        },
    },
};

/** The leads a filter picks. Shared with the export, so a list and its file agree. */
export function leadWhere(filter: LeadFilter): Prisma.LeadWhereInput {
    return {
        ...(filter.sourceId && { sourceId: filter.sourceId }),
        ...(filter.runStatus && RUN_STATUS_WHERE[filter.runStatus]),
        ...(filter.q && {
            OR: [
                { fullName: { contains: filter.q } },
                { email: { contains: filter.q } },
                { phone: { contains: filter.q } },
                { company: { contains: filter.q } },
            ],
        }),
    };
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

    async update(
        id: number,
        changes: LeadChanges | LeadEdit,
    ): Promise<LeadRecord> {
        try {
            return toRecord(
                await this.db.lead.update({
                    where: { id },
                    data: changes,
                    select: leadSelect,
                }),
            );
        } catch (error) {
            if (
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === 'P2002'
            ) {
                throw new LeadEmailTakenError(
                    'email' in changes && changes.email ? changes.email : '',
                );
            }
            throw error;
        }
    }

    /**
     * Takes a lead out of the system with every run, message and delivery report that was theirs. A person on the
     * do-not-contact list stays on it: that list is kept by address, not by lead. Refused while a run is going.
     */
    async remove(id: number): Promise<{ enrollments: number }> {
        try {
            return await this.db.$transaction(async (tx) => {
                const going = await tx.enrollment.count({
                    where: { leadId: id, status: EnrollmentStatus.ACTIVE },
                });
                if (going > 0) throw new LeadInRunError(id);
                // Messages and their reports go with the enrollment (cascade).
                const { count } = await tx.enrollment.deleteMany({
                    where: { leadId: id },
                });
                await tx.lead.delete({ where: { id } });
                return { enrollments: count };
            });
        } catch (error) {
            // A run took the lead in between the check and the delete.
            if (
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === 'P2003'
            ) {
                throw new LeadInRunError(id);
            }
            throw error;
        }
    }

    async findPage(
        filter: LeadFilter,
        paging: { skip: number; take: number },
    ): Promise<{ items: LeadRecord[]; total: number }> {
        const where = leadWhere(filter);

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

    /** Every do-not-contact entry that matches this person's email or phone. */
    async suppressionsFor(
        email: string,
        phone: string | null,
    ): Promise<SuppressionEntry[]> {
        return this.db.suppression.findMany({
            where: {
                OR: [
                    { channel: Channel.EMAIL, address: email },
                    ...(phone
                        ? [{ channel: Channel.WHATSAPP, address: phone }]
                        : []),
                ],
            },
            select: { channel: true, reason: true },
        });
    }
}
