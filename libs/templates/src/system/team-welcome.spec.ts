import { renderTeamWelcome, roleLabel } from './team-welcome.js';

const variables = {
    firstName: 'Arijit',
    appName: 'Nurture',
    roleLabel: 'an operator',
    invitedBy: 'Sunyul Hossen',
    email: 'arijit@example.com',
    temporaryPassword: 'Xk9mPq2RtVw4HnZc',
    loginUrl: 'https://app.example.com/login',
};

describe('renderTeamWelcome', () => {
    it('gives the subject, an HTML body and a plain-text body, each with the sign-in details', () => {
        const mail = renderTeamWelcome(variables);
        expect(mail.subject).toBe('Your Nurture account is ready');
        for (const body of [mail.html, mail.text]) {
            expect(body).toContain('Arijit');
            expect(body).toContain('an operator');
            expect(body).toContain('arijit@example.com');
            expect(body).toContain('Xk9mPq2RtVw4HnZc');
            expect(body).toContain('https://app.example.com/login');
        }
        expect(mail.html).toMatch(/^<!DOCTYPE html>/);
        expect(mail.html).not.toContain('{{');
        expect(mail.text).not.toContain('{{');
        expect(mail.text).not.toContain('<');
    });

    it('escapes values in the HTML body only, so a name cannot add markup to an email', () => {
        const mail = renderTeamWelcome({
            ...variables,
            invitedBy: 'Sunyul <b>&</b> "Co"',
        });
        expect(mail.html).not.toContain('<b>&</b>');
        expect(mail.html).toContain('Sunyul &lt;b&gt;&amp;&lt;/b&gt; &quot;Co&quot;');
        expect(mail.text).toContain('Sunyul <b>&</b> "Co"');
    });

    it('keeps a line break out of the subject', () => {
        expect(
            renderTeamWelcome({ ...variables, appName: 'Nur\nture' }).subject,
        ).toBe('Your Nur ture account is ready');
    });

    it('refuses a missing value instead of mailing a blank', () => {
        const { temporaryPassword: _removed, ...incomplete } = variables;
        expect(() => renderTeamWelcome(incomplete as never)).toThrow(
            /temporaryPassword/,
        );
    });

    it('names both roles', () => {
        expect(roleLabel('ADMIN')).toBe('an admin');
        expect(roleLabel('OPERATOR')).toBe('an operator');
    });
});
