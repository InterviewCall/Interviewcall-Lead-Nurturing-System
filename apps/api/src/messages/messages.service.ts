import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../common/types/authenticated-request.types.js';
import type { Page } from '../common/types/pagination.types.js';
import { MAX_RETRY } from './messages.schemas.js';
import { MessageRepository } from './message.repository.js';
import type {
    FailureReason,
    ListMessagesQuery,
    MessageFilter,
    MessageRow,
    RetryRequest,
    RetryResult,
} from './types/message.types.js';

@Injectable()
export class MessagesService {
    constructor(
        private readonly messages: MessageRepository,
        private readonly audit: AuditService,
    ) {}

    async list(query: ListMessagesQuery): Promise<Page<MessageRow>> {
        const { items, total } = await this.messages.page(query);
        return { items, total, page: query.page, pageSize: query.pageSize };
    }

    reasons(
        filter: Pick<MessageFilter, 'status' | 'channel' | 'runId'>,
    ): Promise<FailureReason[]> {
        return this.messages.reasons(filter);
    }

    /** Sends the chosen messages again. What cannot be sent is reported, not an error. */
    async retry(
        request: RetryRequest,
        actor: AuthUser,
        ip: string | null,
        now = new Date(),
    ): Promise<RetryResult> {
        const ids =
            'ids' in request
                ? [...new Set(request.ids)]
                : await this.messages.idsMatching(request.filter, MAX_RETRY);
        const result =
            ids.length === 0
                ? { retried: 0, skipped: [] }
                : await this.messages.retry(
                      ids,
                      {
                          confirmUnknown: request.confirmUnknown,
                          byName: actor.fullName,
                      },
                      now,
                  );
        await this.audit.record({
            userId: actor.id,
            action: 'message.retry',
            entity: 'message',
            entityId: null,
            detail: {
                selected: ids.length,
                retried: result.retried,
                skipped: result.skipped,
                confirmUnknown: request.confirmUnknown,
                ...('filter' in request
                    ? {
                          filter: {
                              status: request.filter.status,
                              channel: request.filter.channel ?? null,
                              runId: request.filter.runId ?? null,
                              reason: request.filter.reason ?? null,
                              q: request.filter.q ?? null,
                          },
                      }
                    : {}),
            },
            ip,
        });
        return result;
    }
}
