import {
    BadGatewayException,
    BadRequestException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import {
    maskEmail,
    maskPhone,
    normalizeEmail,
    normalizePhone,
} from '@app/common';
import { Channel } from '@app/prisma';
import {
    campaignParams,
    firstName as greetingName,
    renderEmail,
    stepLink,
} from '@app/templates';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import { SequenceRepository } from './sequence.repository.js';
import { TestSendFailed, TestSendGateway } from './test-send.gateway.js';
import type {
    PreviewTemplateInput,
    SenderProfileRecord,
    SequenceRecord,
    TemplateContent,
    TemplatePreview,
    TemplateRecord,
    TestSendInput,
    TestSendOutcome,
} from './types/sequence.types.js';

const SAMPLE_FOOTER = 'You asked to hear from us when you signed up.';

@Injectable()
export class SequencesService {
    constructor(
        private readonly repo: SequenceRepository,
        private readonly gateway: TestSendGateway,
        private readonly audit: AuditService,
    ) {}

    sequences(): Promise<SequenceRecord[]> {
        return this.repo.listSequences();
    }

    senderProfiles(): Promise<SenderProfileRecord[]> {
        return this.repo.listSenderProfiles();
    }

    templates(): Promise<TemplateRecord[]> {
        return this.repo.listTemplates();
    }

    async template(id: number): Promise<TemplateContent> {
        const template = await this.repo.findTemplate(id);
        if (!template) throw new NotFoundException('Template not found');
        return template;
    }

    /** The template filled in for an imaginary lead, so it can be read as the lead would. Nothing is sent. */
    async preview(
        id: number,
        input: PreviewTemplateInput,
    ): Promise<TemplatePreview> {
        const template = await this.template(id);
        const link = (await this.repo.linkFor(id)) ?? {
            url: 'https://example.com/',
            utmContent: 'preview',
        };
        const readinessLink = stepLink(link.url, link.utmContent);
        const name = greetingName(input.firstName) || input.firstName;

        try {
            if (template.channel === Channel.EMAIL) {
                const profile = await this.repo.firstActiveProfileFooter();
                const rendered = renderEmail(
                    {
                        subject: template.subject ?? '',
                        html: template.html ?? '',
                        text: template.text ?? '',
                    },
                    {
                        firstName: name,
                        readinessLink,
                        footerText: SAMPLE_FOOTER,
                        senderFooter: profile?.footer ?? '',
                        unsubscribeUrl: 'https://example.com/unsubscribe',
                    },
                );
                return {
                    channel: Channel.EMAIL,
                    ...rendered,
                    campaignName: null,
                    params: null,
                };
            }
            return {
                channel: Channel.WHATSAPP,
                subject: null,
                html: null,
                text: null,
                campaignName: template.campaignName,
                params: campaignParams(template.campaignParams ?? [], {
                    firstName: name,
                    fullName: input.firstName,
                    readinessLink,
                }),
            };
        } catch (error) {
            throw new BadRequestException(
                `The template cannot be filled in: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }

    /** Sends the template to one address, as a lead would get it, marked as a test. */
    async testSend(
        id: number,
        input: TestSendInput,
        actor: AuthUser,
        ip: string | null,
    ): Promise<TestSendOutcome> {
        const template = await this.template(id);
        const email = template.channel === Channel.EMAIL;
        const to = email ? normalizeEmail(input.to) : normalizePhone(input.to);
        if (!to)
            throw new BadRequestException(
                email
                    ? 'That is not a usable email address'
                    : 'That is not a usable phone number',
            );
        if (
            input.senderProfileId !== undefined &&
            !(await this.repo.senderProfileExists(input.senderProfileId))
        )
            throw new NotFoundException('That sender profile does not exist');
        if (
            input.leadSourceId !== undefined &&
            !(await this.repo.leadSourceExists(input.leadSourceId))
        )
            throw new NotFoundException('That lead source does not exist');

        let outcome: TestSendOutcome;
        try {
            outcome = await this.gateway.send(template.channel, {
                templateId: id,
                to,
                firstName: input.firstName,
                ...(input.senderProfileId !== undefined
                    ? { senderProfileId: input.senderProfileId }
                    : {}),
                ...(input.leadSourceId !== undefined
                    ? { leadSourceId: input.leadSourceId }
                    : {}),
                requestedById: actor.id,
            });
        } catch (error) {
            if (error instanceof TestSendFailed)
                throw new BadGatewayException(
                    `The test could not be sent: ${error.message}`,
                );
            throw error;
        }

        await this.audit.record({
            userId: actor.id,
            action: 'template.test_send',
            entity: 'template',
            entityId: id,
            detail: {
                to: email ? maskEmail(to) : maskPhone(to),
                status: outcome.status,
            },
            ip,
        });
        return outcome;
    }
}
