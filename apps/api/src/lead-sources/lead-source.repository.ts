import { Injectable } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import { Prisma } from '@app/prisma';
import type {
    CreateLeadSourceInput,
    LeadSourceRecord,
    UpdateLeadSourceInput,
} from './types/lead-source.types.js';

const select = {
    id: true,
    name: true,
    footerText: true,
    active: true,
} as const satisfies Prisma.LeadSourceSelect;

/** Thrown by create() when the name is taken, so callers never need Prisma error codes. */
export class LeadSourceNameTakenError extends Error {
    constructor(readonly name: string) {
        super(`A lead source named ${name} already exists`);
        this.name = 'LeadSourceNameTakenError';
    }
}

@Injectable()
export class LeadSourceRepository {
    constructor(private readonly db: DatabaseService) {}

    findAll(): Promise<LeadSourceRecord[]> {
        return this.db.leadSource.findMany({
            select,
            orderBy: [{ name: 'asc' }],
        });
    }

    /** A source that can still receive leads. */
    findActiveById(id: number): Promise<LeadSourceRecord | null> {
        return this.db.leadSource.findFirst({
            where: { id, active: true },
            select,
        });
    }

    async create(data: CreateLeadSourceInput): Promise<LeadSourceRecord> {
        try {
            return await this.db.leadSource.create({ data, select });
        } catch (error) {
            if (
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === 'P2002'
            ) {
                throw new LeadSourceNameTakenError(data.name);
            }
            throw error;
        }
    }

    /** Null when there is no such source. */
    async update(
        id: number,
        data: UpdateLeadSourceInput,
    ): Promise<LeadSourceRecord | null> {
        try {
            return await this.db.leadSource.update({
                where: { id },
                data,
                select,
            });
        } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError) {
                if (error.code === 'P2025') return null;
                if (error.code === 'P2002')
                    throw new LeadSourceNameTakenError(data.name ?? '');
            }
            throw error;
        }
    }
}
