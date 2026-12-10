import type { Channel } from '@app/prisma';

export interface SequenceRecord {
    id: number;
    key: string;
    version: number;
    name: string;
    linkUrl: string;
    active: boolean;
    steps: {
        day: number;
        channel: Channel;
        utmContent: string;
        template: { id: number; key: string; version: number };
    }[];
}

export interface SenderProfileRecord {
    id: number;
    name: string;
    fromName: string;
    fromEmail: string;
    replyTo: string | null;
    active: boolean;
}

export interface TemplateRecord {
    id: number;
    key: string;
    version: number;
    channel: Channel;
    subject: string | null;
    campaignName: string | null;
    campaignParams: string[] | null;
    createdAt: Date;
    usedBy: { sequenceId: number; sequenceName: string; day: number }[];
}

export interface TemplateContent extends TemplateRecord {
    html: string | null;
    text: string | null;
}

export interface TemplatePreview {
    channel: Channel;
    subject: string | null;
    html: string | null;
    text: string | null;
    campaignName: string | null;
    params: string[] | null;
}

export interface PreviewTemplateInput {
    firstName: string;
}

export interface TestSendInput {
    to: string;
    firstName: string;
    senderProfileId?: number | undefined;
    leadSourceId?: number | undefined;
}

export interface TestSendOutcome {
    status: 'sent' | 'queued';
    providerMessageId: string | null;
}
