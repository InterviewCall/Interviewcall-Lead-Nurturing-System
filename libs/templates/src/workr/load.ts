import { readFile } from 'node:fs/promises';
import { WORKR_EMAILS, WORKR_WHATSAPP } from './definition.js';

// Read from source by the seed command only. At send time templates come from the database, so these
// files are not part of the API or worker builds, and this module is left out of the library's index.
const read = (kind: 'html' | 'text', key: string) =>
    readFile(new URL(`./email/${kind}/${key}.hbs`, import.meta.url), 'utf8');

export async function loadWorkrTemplates() {
    const emails = await Promise.all(
        WORKR_EMAILS.map(async ({ key, subject }) => ({
            key,
            version: 1,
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
