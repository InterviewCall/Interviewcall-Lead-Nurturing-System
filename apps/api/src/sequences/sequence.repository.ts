import { Injectable } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import type { Prisma } from '@app/prisma';
import type {
    SenderProfileRecord,
    SequenceRecord,
    TemplateContent,
    TemplateRecord,
} from './types/sequence.types.js';

const templateSelect = {
    id: true,
    key: true,
    version: true,
    channel: true,
    subject: true,
    html: true,
    text: true,
    campaignName: true,
    campaignParams: true,
    createdAt: true,
    steps: {
        orderBy: [{ sequenceId: 'desc' }, { day: 'asc' }],
        select: {
            day: true,
            sequence: { select: { id: true, name: true } },
        },
    },
} as const satisfies Prisma.TemplateSelect;

type TemplateRow = Prisma.TemplateGetPayload<{ select: typeof templateSelect }>;

const asNames = (value: unknown): string[] | null =>
    Array.isArray(value) && value.every((item) => typeof item === 'string')
        ? (value as string[])
        : null;

function toContent(row: TemplateRow): TemplateContent {
    const { steps, campaignParams, ...rest } = row;
    return {
        ...rest,
        campaignParams: asNames(campaignParams),
        usedBy: steps.map((step) => ({
            sequenceId: step.sequence.id,
            sequenceName: step.sequence.name,
            day: step.day,
        })),
    };
}

@Injectable()
export class SequenceRepository {
    constructor(private readonly db: DatabaseService) {}

    async listSequences(): Promise<SequenceRecord[]> {
        return this.db.sequence.findMany({
            orderBy: { id: 'desc' },
            select: {
                id: true,
                key: true,
                version: true,
                name: true,
                linkUrl: true,
                active: true,
                steps: {
                    orderBy: [{ day: 'asc' }, { channel: 'asc' }],
                    select: {
                        day: true,
                        channel: true,
                        utmContent: true,
                        template: {
                            select: { id: true, key: true, version: true },
                        },
                    },
                },
            },
        });
    }

    listSenderProfiles(): Promise<SenderProfileRecord[]> {
        return this.db.senderProfile.findMany({
            orderBy: { id: 'asc' },
            select: {
                id: true,
                name: true,
                fromName: true,
                fromEmail: true,
                replyTo: true,
                active: true,
            },
        });
    }

    async listTemplates(): Promise<TemplateRecord[]> {
        const rows = await this.db.template.findMany({
            orderBy: [{ key: 'asc' }, { channel: 'asc' }, { version: 'desc' }],
            select: templateSelect,
        });
        return rows.map((row) => {
            const { html: _html, text: _text, ...rest } = toContent(row);
            return rest;
        });
    }

    async findTemplate(id: number): Promise<TemplateContent | null> {
        const row = await this.db.template.findUnique({
            where: { id },
            select: templateSelect,
        });
        return row ? toContent(row) : null;
    }

    /** The page a message of this template links to, and what names the message in the link. */
    async linkFor(
        templateId: number,
    ): Promise<{ url: string; utmContent: string } | null> {
        const step = await this.db.sequenceStep.findFirst({
            where: { templateId },
            orderBy: [{ sequenceId: 'desc' }, { day: 'asc' }],
            select: {
                utmContent: true,
                sequence: { select: { linkUrl: true } },
            },
        });
        return step
            ? { url: step.sequence.linkUrl, utmContent: step.utmContent }
            : null;
    }

    /** The profile used when none is chosen, and the footer lines it adds. */
    firstActiveProfileFooter(): Promise<{ footer: string | null } | null> {
        return this.db.senderProfile.findFirst({
            where: { active: true },
            orderBy: { id: 'asc' },
            select: { footer: true },
        });
    }

    async senderProfileExists(id: number): Promise<boolean> {
        return (await this.db.senderProfile.count({ where: { id } })) === 1;
    }

    async leadSourceExists(id: number): Promise<boolean> {
        return (await this.db.leadSource.count({ where: { id } })) === 1;
    }
}
