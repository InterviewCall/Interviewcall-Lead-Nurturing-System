import { renderEmail, type EmailVariables } from '../render.js';
import { campaignParams, firstName, stepLink } from '../variables.js';
import {
    TESTING_SEQUENCE,
    WORKR_SEQUENCE,
    workrLinkUrl,
} from './definition.js';
import { loadWorkrTemplates } from './load.js';

const templates = await loadWorkrTemplates();
const emails = templates.filter((template) => template.channel === 'EMAIL');

const variables: EmailVariables = {
    firstName: 'Priya',
    readinessLink: stepLink(workrLinkUrl(), 'workr_d02_reframe'),
    footerText: 'You are receiving this because you signed up on WorkR.',
    senderFooter: '',
    unsubscribeUrl: 'https://nurture.example.com/u/token123',
};

describe('WorkR sequence', () => {
    it('has the nine messages of the current nurture', () => {
        expect(
            WORKR_SEQUENCE.steps.map((step) => `${step.day}:${step.channel}`),
        ).toEqual([
            '0:EMAIL',
            '0:WHATSAPP',
            '2:EMAIL',
            '4:EMAIL',
            '5:WHATSAPP',
            '7:EMAIL',
            '10:EMAIL',
            '12:WHATSAPP',
            '15:EMAIL',
        ]);
    });

    it('has a template for every step', () => {
        for (const step of WORKR_SEQUENCE.steps) {
            expect(
                templates.some(
                    (t) =>
                        t.key === step.templateKey &&
                        t.channel === step.channel,
                ),
                step.templateKey,
            ).toBe(true);
        }
        expect(emails).toHaveLength(6);
        expect(templates).toHaveLength(9);
    });

    it.each(emails.map((email) => [email.key, email] as const))(
        'renders %s with a working unsubscribe link',
        (_key, email) => {
            const out = renderEmail(email, variables);
            expect(out.subject).toBe(email.subject);
            expect(out.html).toContain('Hi Priya,');
            expect(out.text).toContain('Hi Priya,');
            expect(out.text).toContain(variables.readinessLink);
            expect(out.text).toContain(
                'Unsubscribe: https://nurture.example.com/u/token123',
            );
            expect(out.html).toContain(
                'href="https://nurture.example.com/u/token123"',
            );
            expect(out.html + out.text).not.toContain('{{');
        },
    );

    it('sends the emails as plain, personal-looking messages', () => {
        for (const email of emails) {
            expect(email.version, email.key).toBe(3);
            // A grey page with a card around the text is what newsletters look like, and mail apps sort it as a promotion.
            expect(email.html, email.key).not.toMatch(
                /<table|<img|background|border/i,
            );
            // One link to the readiness check, and the unsubscribe link.
            expect(email.html.match(/href=/g), email.key).toHaveLength(2);
        }
        expect(WORKR_SEQUENCE.version).toBe(3);
    });

    it('invites a reply in every email, in both the HTML and the plain text', () => {
        // A reply is the clearest sign to a mail app that this is a personal message, so it is worth asking for.
        for (const email of emails) {
            expect(email.html, email.key).toContain('just reply to this email');
            expect(email.text, email.key).toContain('just reply to this email');
        }
    });

    it('escapes uploaded values in HTML but not in plain text', () => {
        const out = renderEmail(emails[0], {
            ...variables,
            firstName: '<b>&',
            senderFooter: 'InterviewCall, Kolkata',
        });
        expect(out.html).toContain('Hi &lt;b&gt;&amp;,');
        expect(out.text).toContain('Hi <b>&,');
        expect(out.html).toContain('InterviewCall, Kolkata');
        expect(out.text).toContain('InterviewCall, Kolkata');
    });

    it('fails loudly on a variable nobody supplies', () => {
        const broken = { subject: 'Hi {{firstNam}}', html: '', text: '' };
        expect(() => renderEmail(broken, variables)).toThrow(/firstNam/);
    });

    it('keeps a line break out of the subject', () => {
        const template = { subject: 'Hi {{firstName}}', html: '', text: '' };
        expect(
            renderEmail(template, {
                ...variables,
                firstName: 'A\r\nBcc: x@example.com',
            }).subject,
        ).toBe('Hi A Bcc: x@example.com');
    });
});

describe('message variables', () => {
    it('greets people by a tidied first name', () => {
        expect(firstName('  aRIJIT ganguly')).toBe('Arijit');
        expect(firstName('')).toBe('');
    });

    it('builds the same tracked link WorkR sends', () => {
        expect(
            stepLink(
                workrLinkUrl('https://check.example.com/'),
                'workr_d02_reframe',
            ),
        ).toBe(
            'https://check.example.com/?utm_source=workr&utm_medium=email&utm_campaign=workr_nurture&utm_content=workr_d02_reframe',
        );
    });

    it('fills campaign parameters in order and refuses a missing one', () => {
        expect(campaignParams(['firstName'], { firstName: 'Priya' })).toEqual([
            'Priya',
        ]);
        expect(() => campaignParams(['firstName'], { firstName: '' })).toThrow(
            /firstName/,
        );
    });
});

describe('Testing sequence', () => {
    it('is four messages over three days, so a test takes minutes', () => {
        expect(
            TESTING_SEQUENCE.steps.map((step) => `${step.day}:${step.channel}`),
        ).toEqual(['0:EMAIL', '0:WHATSAPP', '1:EMAIL', '2:WHATSAPP']);
    });

    it('uses real WorkR templates and a key of its own', () => {
        for (const step of TESTING_SEQUENCE.steps) {
            expect(
                templates.some(
                    (t) =>
                        t.key === step.templateKey &&
                        t.channel === step.channel,
                ),
                step.templateKey,
            ).toBe(true);
        }
        expect(TESTING_SEQUENCE.key).not.toBe(WORKR_SEQUENCE.key);
    });

    it('gives every message its own utm_content', () => {
        const all = TESTING_SEQUENCE.steps.map((step) => step.utmContent);
        expect(new Set(all).size).toBe(all.length);
    });
});
