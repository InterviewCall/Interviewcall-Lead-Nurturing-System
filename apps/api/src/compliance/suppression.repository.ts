import { Injectable } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import { Channel, Prisma } from '@app/prisma';
import type {
    ListSuppressionsQuery,
    SuppressionView,
} from './types/compliance.types.js';

const select = {
    id: true,
    channel: true,
    address: true,
    reason: true,
    note: true,
    createdAt: true,
    createdBy: { select: { id: true, fullName: true } },
} satisfies Prisma.SuppressionSelect;

type Row = Prisma.SuppressionGetPayload<{ select: typeof select }>;
type Owner = { id: number; fullName: string } | null;

/** The entries a filter picks. Shared with the export, so a list and its file agree. */
export function suppressionWhere(
    query: Pick<ListSuppressionsQuery, 'reason' | 'channel' | 'q'>,
): Prisma.SuppressionWhereInput {
    return {
        ...(query.reason && { reason: query.reason }),
        ...(query.channel && { channel: query.channel }),
        ...(query.q && {
            OR: [
                { address: { contains: query.q } },
                { note: { contains: query.q } },
            ],
        }),
    };
}

@Injectable()
export class SuppressionRepository {
    constructor(private readonly db: DatabaseService) {}

    async page(
        query: ListSuppressionsQuery,
    ): Promise<{ items: SuppressionView[]; total: number }> {
        const where = suppressionWhere(query);
        const [rows, total] = await this.db.$transaction([
            this.db.suppression.findMany({
                where,
                select,
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                skip: (query.page - 1) * query.pageSize,
                take: query.pageSize,
            }),
            this.db.suppression.count({ where }),
        ]);
        return { items: await this.withLeads(rows), total };
    }

    async find(id: number): Promise<SuppressionView | null> {
        const row = await this.db.suppression.findUnique({
            where: { id },
            select,
        });
        return row ? (await this.withLeads([row]))[0]! : null;
    }

    async findByAddress(
        channel: Channel,
        address: string,
    ): Promise<SuppressionView | null> {
        const row = await this.db.suppression.findUnique({
            where: { channel_address: { channel, address } },
            select,
        });
        return row ? (await this.withLeads([row]))[0]! : null;
    }

    async remove(id: number): Promise<boolean> {
        const { count } = await this.db.suppression.deleteMany({
            where: { id },
        });
        return count === 1;
    }

    /** Links each entry to the lead it belongs to, so the list can lead to their page. */
    private async withLeads(rows: Row[]): Promise<SuppressionView[]> {
        const emails = rows
            .filter((row) => row.channel === Channel.EMAIL)
            .map((row) => row.address);
        const phones = rows
            .filter((row) => row.channel === Channel.WHATSAPP)
            .map((row) => row.address);
        const [byEmail, byPhone] = await Promise.all([
            emails.length > 0
                ? this.db.lead.findMany({
                      where: { email: { in: emails } },
                      select: { id: true, fullName: true, email: true },
                  })
                : [],
            phones.length > 0
                ? this.db.lead.findMany({
                      where: { phone: { in: phones } },
                      orderBy: { id: 'asc' },
                      select: { id: true, fullName: true, phone: true },
                  })
                : [],
        ]);
        const emailOwner = new Map<string, Owner>(
            byEmail.map((lead) => [
                lead.email,
                { id: lead.id, fullName: lead.fullName },
            ]),
        );
        const phoneOwner = new Map<string, Owner>();
        // A number can be shared; the oldest lead is the one shown.
        for (const lead of byPhone)
            if (lead.phone && !phoneOwner.has(lead.phone))
                phoneOwner.set(lead.phone, {
                    id: lead.id,
                    fullName: lead.fullName,
                });
        return rows.map((row) => ({
            ...row,
            lead:
                (row.channel === Channel.EMAIL
                    ? emailOwner.get(row.address)
                    : phoneOwner.get(row.address)) ?? null,
        }));
    }
}
