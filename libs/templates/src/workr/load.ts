import { readFile } from 'node:fs/promises';
import { WORKR_EMAILS, WORKR_WHATSAPP } from './definition.js';

// Read from source by the seed command only. At send time templates come from the database, so these
// files are not part of the API or worker builds, and this module is left out of the library's index.
const read = (kind: 'html' | 'text', key: string) =>
    readFile(new URL(`./email/${kind}/${key}.hbs`, import.meta.url), 'utf8');

/**
 * Version 3 of the emails is the plain, personal-looking layout with a line that invites a reply. Version 1 was a
 * newsletter-style card and version 2 the same plain layout without the reply line; both stay in databases that already
 * have them, because messages were sent from them, and new runs use the sequence built on version 3.
 */
const EMAIL_VERSION = 3;

export async function loadWorkrTemplates() {
    const emails = await Promise.all(
        WORKR_EMAILS.map(async ({ key, subject }) => ({
            key,
            version: EMAIL_VERSION,
            channel: 'EMAIL' as const,
            subject,
            html: await read('html', key),
            text: await read('text', key),
        })),
    );
    const whatsapp = WORKR_WHATSAPP.map(({ key, params }) => ({
        key,
        version: 1,
        channel: 'WHATSAPP' as const,
        campaignName: key,
        campaignParams: [...params],
    }));
    return [...emails, ...whatsapp];
}
