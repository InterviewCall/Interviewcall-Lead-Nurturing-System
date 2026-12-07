import {
    WORKR_LEAD_SOURCE,
    WORKR_SENDER_PROFILE_NAME,
    WORKR_SEQUENCE,
    workrLinkUrl,
} from '../../../templates/src/workr/definition.js';
import { loadWorkrTemplates } from '../../../templates/src/workr/load.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';

type Env = Record<string, string | undefined>;

/**
 * Loads the WorkR 15-day sequence. Only missing rows are created: a template or sequence version that
 * exists is never rewritten, because messages may already have been sent from it. To change one, add a version.
 */
export async function seedWorkr(prisma: PrismaClient, env: Env): Promise<void> {
    await prisma.leadSource.upsert({
        where: { name: WORKR_LEAD_SOURCE.name },
        update: {},
        create: WORKR_LEAD_SOURCE,
    });

    const fromEmail = env.SEED_SENDER_FROM_EMAIL?.trim();
    if (fromEmail) {
        await prisma.senderProfile.upsert({
            where: { name: WORKR_SENDER_PROFILE_NAME },
            update: {},
            create: {
                name: WORKR_SENDER_PROFILE_NAME,
                fromEmail,
                fromName: env.SEED_SENDER_FROM_NAME?.trim() || 'InterviewCall',
                replyTo: env.SEED_SENDER_REPLY_TO?.trim() || null,
                sesConfigurationSet:
                    env.SEED_SENDER_CONFIGURATION_SET?.trim() || null,
            },
        });
    } else {
        console.log(
            'Sender profile skipped: set SEED_SENDER_FROM_EMAIL and run the seed again',
        );
    }

    const templateIds = new Map<string, number>();
    for (const template of await loadWorkrTemplates()) {
        const { key, channel, version } = template;
        const row = await prisma.template.upsert({
            where: { key_channel_version: { key, channel, version } },
            update: {},
            create: template,
            select: { id: true },
        });
        templateIds.set(`${channel}:${key}`, row.id);
    }

    const { key, version, name, steps } = WORKR_SEQUENCE;
    const existing = await prisma.sequence.findUnique({
        where: { key_version: { key, version } },
        select: { id: true },
    });
    if (existing) {
        console.log(
            `Sequence ${key} v${version} already present, left unchanged`,
        );
        return;
    }
    await prisma.sequence.create({
        data: {
            key,
            version,
            name,
            linkUrl: workrLinkUrl(env.READINESS_LINK_BASE_URL),
            steps: {
                create: steps.map((step) => {
                    const templateId = templateIds.get(
                        `${step.channel}:${step.templateKey}`,
                    );
                    if (!templateId)
                        throw new Error(
                            `No ${step.channel} template called ${step.templateKey}`,
                        );
                    return {
                        day: step.day,
                        channel: step.channel,
                        utmContent: step.utmContent,
                        templateId,
                    };
                }),
            },
        },
    });
    console.log(
        `Sequence ${key} v${version} created with ${steps.length} messages`,
    );
}
