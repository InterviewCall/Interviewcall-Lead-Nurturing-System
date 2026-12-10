import { verifyUnsubscribeToken } from '@app/common';
import {
    composeEmail,
    composeWhatsApp,
    TemplateProblem,
    unsubscribeUrl,
} from './compose.js';

const profile = {
    fromName: 'InterviewCall',
    fromEmail: 'nurture@example.com',
    replyTo: null,
    sesConfigurationSet: 'nurture',
    footer: 'Lane 1, Kolkata',
};
const template = {
    subject: 'Hi {{firstName}}',
    html: '<p>{{firstName}}, <a href="{{readinessLink}}">go</a></p><p>{{footerText}}</p><p>{{senderFooter}}</p><a href="{{unsubscribeUrl}}">stop</a>',
    text: '{{firstName}} {{readinessLink}} {{footerText}} {{senderFooter}} {{unsubscribeUrl}}',
};
const link = { url: 'https://example.com/check', utmContent: 'day0-email' };
const settings = { baseUrl: 'https://api.example.com', secret: 's'.repeat(32) };

describe('composeEmail', () => {
    const email = composeEmail({
        messageRef: '12',
        template,
        lead: { fullName: '  aRIJIT ganguly', email: 'a@example.com' },
        profile,
        link,
        footerText: 'You asked to hear from us.',
        unsubscribeUrl: unsubscribeUrl(settings, 12),
    });

    it('greets the person by first name and traces the link to the message', () => {
        expect(email.subject).toBe('Hi Arijit');
        expect(email.text).toContain(
            'https://example.com/check?utm_content=day0-email',
        );
    });

    it('carries the sender and the provider settings', () => {
        expect(email.from).toEqual({
            name: 'InterviewCall',
            email: 'nurture@example.com',
        });
        expect(email.configurationSet).toBe('nurture');
        expect(email).not.toHaveProperty('replyTo');
        expect(email.messageRef).toBe('12');
        expect(email.to).toBe('a@example.com');
    });

    it('puts a signed unsubscribe link in the body and the header', () => {
        expect(email.unsubscribeUrl).toMatch(
            /^https:\/\/api\.example\.com\/api\/v1\/u\/12\./,
        );
        expect(email.html).toContain(email.unsubscribeUrl);
        const token = email.unsubscribeUrl.split('/u/')[1]!;
        expect(verifyUnsubscribeToken(settings.secret, token)).toBe(12);
    });

    it('marks a test', () => {
        const test = composeEmail({
            messageRef: 'test-1',
            template,
            lead: { fullName: 'Test', email: 'a@example.com' },
            profile,
            link,
            footerText: 'x',
            unsubscribeUrl: 'https://example.com/u',
            subjectPrefix: '[Test] ',
        });
        expect(test.subject).toBe('[Test] Hi Test');
    });

    it('refuses a template with a part missing', () => {
        expect(() =>
            composeEmail({
                messageRef: '1',
                template: { ...template, html: null },
                lead: { fullName: 'A', email: 'a@example.com' },
                profile,
                link,
                footerText: 'x',
                unsubscribeUrl: 'https://example.com/u',
            }),
        ).toThrow(TemplateProblem);
    });

    it('refuses a template that names a value it does not get', () => {
        expect(() =>
            composeEmail({
                messageRef: '1',
                template: { ...template, subject: '{{nickname}}' },
                lead: { fullName: 'A', email: 'a@example.com' },
                profile,
                link,
                footerText: 'x',
                unsubscribeUrl: 'https://example.com/u',
            }),
        ).toThrow();
    });
});

describe('composeWhatsApp', () => {
    const lead = {
        fullName: 'Arijit Ganguly',
        email: 'a@example.com',
        phone: '+917044610338',
        company: null,
    };

    it('fills the campaign parameters in order', () => {
        const message = composeWhatsApp({
            messageRef: '5',
            template: {
                campaignName: 'ProblemDiagnosisWorkr',
                campaignParams: ['firstName'],
            },
            lead,
            phone: lead.phone,
            link,
        });
        expect(message).toEqual({
            messageRef: '5',
            campaignName: 'ProblemDiagnosisWorkr',
            phone: '+917044610338',
            userName: 'Arijit Ganguly',
            templateParams: ['Arijit'],
        });
    });

    it('says which parameter has no value', () => {
        expect(() =>
            composeWhatsApp({
                messageRef: '5',
                template: { campaignName: 'X', campaignParams: ['company'] },
                lead,
                phone: lead.phone,
                link,
            }),
        ).toThrow(/company/);
    });

    it('refuses a template without a campaign', () => {
        expect(() =>
            composeWhatsApp({
                messageRef: '5',
                template: { campaignName: null, campaignParams: [] },
                lead,
                phone: lead.phone,
                link,
            }),
        ).toThrow(TemplateProblem);
    });
});
