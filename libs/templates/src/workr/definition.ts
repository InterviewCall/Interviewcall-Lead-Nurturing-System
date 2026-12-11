import { TESTING_SEQUENCE_KEY } from '../../../contracts/src/testing-sequence.js';
import type { TemplateChannel } from '../channels.js';

/** The WorkR nurture as it runs today in User-Service and notification-service. */

export const WORKR_LEAD_SOURCE = {
    name: 'WorkR',
    footerText: 'You are receiving this because you signed up on WorkR.',
};

export const WORKR_SENDER_PROFILE_NAME = 'WorkR';

const DEFAULT_LINK =
    'https://ai-proof-engineering-readiness-chec.vercel.app/job-switch';

/** The readiness check page with WorkR's tracking parameters; each step adds its own utm_content. */
export function workrLinkUrl(base?: string): string {
    const url = new URL(base?.trim() || DEFAULT_LINK);
    url.searchParams.set('utm_source', 'workr');
    url.searchParams.set('utm_medium', 'email');
    url.searchParams.set('utm_campaign', 'workr_nurture');
    return url.toString();
}

export const WORKR_EMAILS = [
    {
        key: 'ProblemDiagnosisWorkr',
        subject: 'Why are you applying but still not getting interview calls?',
    },
    {
        key: 'ReframeWorkr',
        subject: 'Applying to more jobs may not fix the problem',
    },
    {
        key: 'AbhinayProofWorkr',
        subject: "He wasn't getting interviews — what changed",
    },
    {
        key: 'SubhadipProofWorkr',
        subject: "Why preparation alone wasn't enough for him",
    },
    {
        key: 'DecisionFramingWorkr',
        subject: 'Should you be trying to switch right now?',
    },
    { key: 'CloseActiveNurtureWorkr', subject: "I'll leave this with you" },
] as const;

/** `key` doubles as the AiSensy campaign name. */
export const WORKR_WHATSAPP = [
    { key: 'ProblemDiagnosisWorkr', params: ['firstName'] },
    { key: 'AbhinayProofWorkrWA', params: ['firstName'] },
    { key: 'ReadinessAccessWorkrWA', params: ['firstName'] },
] as const;

export interface SequenceStepDefinition {
    day: number;
    channel: TemplateChannel;
    templateKey: string;
    utmContent: string;
}

const step = (
    day: number,
    channel: TemplateChannel,
    templateKey: string,
    utmContent: string,
): SequenceStepDefinition => ({
    day,
    channel,
    templateKey,
    utmContent,
});

export const WORKR_SEQUENCE = {
    key: 'workr-15-day',
    version: 2,
    name: 'WorkR 15-day nurture',
    steps: [
        step(0, 'EMAIL', 'ProblemDiagnosisWorkr', 'product_company_readiness'),
        step(
            0,
            'WHATSAPP',
            'ProblemDiagnosisWorkr',
            'product_company_readiness',
        ),
        step(2, 'EMAIL', 'ReframeWorkr', 'workr_d02_reframe'),
        step(4, 'EMAIL', 'AbhinayProofWorkr', 'workr_d04_abhinay'),
        step(5, 'WHATSAPP', 'AbhinayProofWorkrWA', 'workr_d05_whatsapp'),
        step(7, 'EMAIL', 'SubhadipProofWorkr', 'workr_d07_subhadip'),
        step(10, 'EMAIL', 'DecisionFramingWorkr', 'workr_d10_decision'),
        step(12, 'WHATSAPP', 'ReadinessAccessWorkrWA', 'workr_d12_whatsapp'),
        step(15, 'EMAIL', 'CloseActiveNurtureWorkr', 'workr_d15_close'),
    ],
};

/**
 * A short sequence for trying the whole flow in minutes instead of 15 days: four messages over three days.
 * It uses WorkR's real templates (the WhatsApp ones are the campaigns AiSensy already knows), so what arrives is
 * what a lead would get. Start it with the test clock at 2 minutes a day: Day 0 goes out at once, Day 1 two
 * minutes later and Day 2 four minutes later. It is only added outside production and is never the default.
 */
export const TESTING_SEQUENCE = {
    key: TESTING_SEQUENCE_KEY,
    version: 1,
    name: 'Testing sequence',
    steps: [
        step(0, 'EMAIL', 'ProblemDiagnosisWorkr', 'testing_d00_email'),
        step(0, 'WHATSAPP', 'ProblemDiagnosisWorkr', 'testing_d00_whatsapp'),
        step(1, 'EMAIL', 'ReframeWorkr', 'testing_d01_email'),
        step(2, 'WHATSAPP', 'AbhinayProofWorkrWA', 'testing_d02_whatsapp'),
    ],
};
