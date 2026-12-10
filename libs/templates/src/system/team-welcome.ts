import Handlebars from 'handlebars';
import type { EmailTemplate } from '../render.js';
import html from './email/html/TeamWelcome.hbs?raw';
import text from './email/text/TeamWelcome.hbs?raw';

export interface TeamWelcomeVariables {
    firstName: string;
    /** The product's name as the person knows it. */
    appName: string;
    /** "an admin" or "an operator". */
    roleLabel: string;
    /** Who added them. */
    invitedBy: string;
    email: string;
    temporaryPassword: string;
    /** The page where they sign in. */
    loginUrl: string;
}

const SUBJECT = 'Your {{appName}} account is ready';

// `strict` turns a misspelt {{variable}} into an error instead of a blank in someone's inbox.
const render = (
    source: string,
    variables: TeamWelcomeVariables,
    escape: boolean,
): string =>
    Handlebars.compile<TeamWelcomeVariables>(source, {
        strict: true,
        noEscape: !escape,
    })(variables);

/**
 * The email a new team member gets with their temporary password. Values are HTML-escaped in the HTML body and
 * taken as they are in the subject and the plain-text body.
 *
 * The templates are .hbs files next to this one. They are bundled into the build, because unlike the nurture
 * templates they do not live in the database: they belong to the product and change with a release.
 */
export function renderTeamWelcome(
    variables: TeamWelcomeVariables,
): EmailTemplate {
    return {
        subject: render(SUBJECT, variables, false)
            .replace(/\s+/g, ' ')
            .trim(),
        html: render(html, variables, true),
        text: render(text, variables, false),
    };
}

export const roleLabel = (role: 'ADMIN' | 'OPERATOR'): string =>
    role === 'ADMIN' ? 'an admin' : 'an operator';
