import { z } from 'zod';

/** Trimmed and lower-cased, so the same address typed two ways is one lead. */
export const emailSchema = z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email().max(191));

/** The cleaned address, or null when it is not a usable email. */
export function normalizeEmail(raw: string): string | null {
    const parsed = emailSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

/** "priya@example.com" -> "p***@example.com", for logs. */
export function maskEmail(email: string): string {
    const at = email.lastIndexOf('@');
    if (at < 1) return '***';
    return `${email[0]}***${email.slice(at)}`;
}
