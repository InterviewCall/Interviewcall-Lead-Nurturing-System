import { Inject, Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '@app/database';
import { UserStatus } from '@app/prisma';
import {
    TEAM_WELCOME_MAX_AGE_MS,
    type TeamWelcomeJob,
    type TeamWelcomeResult,
} from '@app/contracts';
import { firstName, renderTeamWelcome, roleLabel } from '@app/templates';
import { WORKER_CONFIG, type WorkerConfig } from '../config/worker.config.js';
import {
    EMAIL_SENDER,
    type EmailSender,
} from '../senders/email/email-sender.js';
import { SendError } from '../senders/send-error.js';

const APP_NAME = 'Nurture';

/**
 * Emails a new team member their temporary password, from the system address. It is not a nurture message: it is
 * not recorded as one, carries no unsubscribe header and is never sent to a lead.
 *
 * Like a test send it reports a failure by throwing, and the API that is waiting for the job turns that into an
 * answer for the admin. The job is not retried, so a person is not mailed the same password twice.
 */
@Injectable()
export class TeamWelcomeService {
    private readonly logger = new Logger(TeamWelcomeService.name);

    constructor(
        private readonly db: DatabaseService,
        @Inject(EMAIL_SENDER) private readonly email: EmailSender,
        @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    ) {}

    async send(job: TeamWelcomeJob): Promise<TeamWelcomeResult> {
        if (Date.now() - job.queuedAt > TEAM_WELCOME_MAX_AGE_MS)
            throw new SendError(
                'This welcome email waited too long to be sent. Reset their password to send a new one.',
                'permanent',
            );

        const user = await this.db.user.findUnique({
            where: { id: job.userId },
            select: {
                fullName: true,
                email: true,
                role: true,
                status: true,
            },
        });
        if (!user) throw new SendError('That team member no longer exists', 'permanent');
        // Once they have chosen their own password, this one is dead, and mailing it would only confuse them.
        if (user.status !== UserStatus.UNACTIVATED)
            throw new SendError(
                'They have already signed in or been deactivated, so the temporary password was not sent',
                'permanent',
            );
        const inviter = await this.db.user.findUnique({
            where: { id: job.invitedById },
            select: { fullName: true },
        });

        const content = renderTeamWelcome({
            firstName: firstName(user.fullName) || 'there',
            appName: APP_NAME,
            roleLabel: roleLabel(user.role),
            invitedBy: inviter?.fullName.trim() || 'An admin',
            email: user.email,
            temporaryPassword: job.temporaryPassword,
            loginUrl: this.config.systemMail.loginUrl,
        });

        const result = await this.email.send({
            // Only used to tag the message with the provider. Nothing in the database has this reference.
            messageRef: `welcome-${job.userId}-${Date.now().toString(36)}`,
            from: this.config.systemMail.from,
            to: user.email,
            ...content,
        });
        this.logger.log(`Welcome email sent to user ${job.userId}`);
        return { providerMessageId: result.providerMessageId };
    }
}
