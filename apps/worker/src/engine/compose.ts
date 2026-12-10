import {
    campaignParams,
    firstName,
    renderEmail,
    stepLink,
    type EmailTemplate,
} from '@app/templates';
import { signUnsubscribeToken } from '@app/common';
import type { OutgoingEmail } from '../senders/email/email-sender.js';
import type { OutgoingWhatsApp } from '../senders/whatsapp/whatsapp-sender.js';

export interface EmailTemplateRow {
    subject: string | null;
    html: string | null;
    text: string | null;
}

export interface WhatsAppTemplateRow {
    campaignName: string | null;
    campaignParams: unknown;
}

export interface SenderProfileRow {
    fromName: string;
    fromEmail: string;
    replyTo: string | null;
    sesConfigurationSet: string | null;
    footer: string | null;
}

export interface ComposeLead {
    fullName: string;
    email: string;
    phone: string | null;
    company: string | null;
}

export interface UnsubscribeSettings {
    baseUrl: string;
    secret: string;
}

/** Where a person goes to stop the emails. The same address is in the List-Unsubscribe header. */
export const unsubscribeUrl = (
    settings: UnsubscribeSettings,
    messageId: number,
): string =>
    `${settings.baseUrl}/api/v1/u/${signUnsubscribeToken(settings.secret, messageId)}`;

/** A template that is missing a part it needs. Nothing about the person or the provider can fix it. */
export class TemplateProblem extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'TemplateProblem';
    }
}

function emailParts(template: EmailTemplateRow): EmailTemplate {
    if (!template.subject || !template.html || !template.text)
        throw new TemplateProblem(
            'The email template has no subject, HTML or text',
        );
    return {
        subject: template.subject,
        html: template.html,
        text: template.text,
    };
}

export interface ComposeEmailInput {
    /** The id this email goes by at the provider: our message id, or a label for a test. */
    messageRef: string;
    template: EmailTemplateRow;
    lead: Pick<ComposeLead, 'fullName' | 'email'>;
    profile: SenderProfileRow;
    /** The sequence page and the utm_content naming this message. */
    link: { url: string; utmContent: string };
    /** Why the person is getting email at all: from their lead source. */
    footerText: string;
    unsubscribeUrl: string;
    /** Marks a test, so nobody mistakes it for a real one. */
    subjectPrefix?: string;
}

/** A nurture email always has its unsubscribe link, unlike other mail the product sends. */
export function composeEmail(
    input: ComposeEmailInput,
): OutgoingEmail & { unsubscribeUrl: string } {
    const rendered = renderEmail(emailParts(input.template), {
        firstName: firstName(input.lead.fullName) || 'there',
        readinessLink: stepLink(input.link.url, input.link.utmContent),
        footerText: input.footerText,
        senderFooter: input.profile.footer ?? '',
        unsubscribeUrl: input.unsubscribeUrl,
    });
    return {
        messageRef: input.messageRef,
        from: { name: input.profile.fromName, email: input.profile.fromEmail },
        ...(input.profile.replyTo ? { replyTo: input.profile.replyTo } : {}),
        ...(input.profile.sesConfigurationSet
            ? { configurationSet: input.profile.sesConfigurationSet }
            : {}),
        to: input.lead.email,
        subject: `${input.subjectPrefix ?? ''}${rendered.subject}`,
        html: rendered.html,
        text: rendered.text,
        unsubscribeUrl: input.unsubscribeUrl,
    };
}

export interface ComposeWhatsAppInput {
    messageRef: string;
    template: WhatsAppTemplateRow;
    lead: ComposeLead;
    /** E.164. */
    phone: string;
    link: { url: string; utmContent: string };
}

export function composeWhatsApp(input: ComposeWhatsAppInput): OutgoingWhatsApp {
    const { template, lead } = input;
    if (!template.campaignName)
        throw new TemplateProblem('The WhatsApp template has no campaign name');
    const names = template.campaignParams;
    if (!Array.isArray(names) || !names.every((n) => typeof n === 'string'))
        throw new TemplateProblem(
            'The WhatsApp template has no list of parameters',
        );
    const values: Record<string, string> = {
        firstName: firstName(lead.fullName),
        fullName: lead.fullName,
        company: lead.company ?? '',
        readinessLink: stepLink(input.link.url, input.link.utmContent),
    };
    return {
        messageRef: input.messageRef,
        campaignName: template.campaignName,
        phone: input.phone,
        userName: lead.fullName,
        templateParams: campaignParams(names as string[], values),
    };
}
