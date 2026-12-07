import Handlebars from 'handlebars';

export interface EmailTemplate {
    subject: string;
    html: string;
    text: string;
}

export interface EmailVariables {
    firstName: string;
    readinessLink: string;
    /** Why this person is getting the email; comes from the lead source. */
    footerText: string;
    /** Extra lines from the sender profile, or "". */
    senderFooter: string;
    unsubscribeUrl: string;
}

// `strict` turns a misspelt {{variable}} into an error instead of a blank in someone's inbox.
const render = (
    source: string,
    variables: EmailVariables,
    escape: boolean,
): string =>
    Handlebars.compile<EmailVariables>(source, {
        strict: true,
        noEscape: !escape,
    })(variables);

/** Values are HTML-escaped in the HTML body. The subject and the plain-text body take them as they are. */
export function renderEmail(
    template: EmailTemplate,
    variables: EmailVariables,
): EmailTemplate {
    return {
        // A subject is one header line: a line break in it must never reach the provider.
        subject: render(template.subject, variables, false)
            .replace(/\s+/g, ' ')
            .trim(),
        html: render(template.html, variables, true),
        text: render(template.text, variables, false),
    };
}
