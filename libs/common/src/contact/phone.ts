/**
 * Turns a phone number as people type it into E.164 ("+919876543210"), or null when it can't be used.
 * Numbers without a country code get `defaultCountryCode`. A leading trunk 0 is dropped, and an Indian
 * number must be a 10-digit mobile starting 6 to 9.
 */
export function normalizePhone(
    raw: string,
    defaultCountryCode = '91',
): string | null {
    const trimmed = raw.trim();
    // Letters mean this is not a phone number, even if some digits are left after removing them.
    if (/[A-Za-z]/.test(trimmed)) return null;
    const digits = trimmed.replace(/\D/g, '');
    if (!digits) return null;

    let e164: string;
    if (trimmed.startsWith('+')) {
        e164 = digits;
    } else if (digits.startsWith('00')) {
        e164 = digits.slice(2);
    } else if (digits.length === 10) {
        e164 = defaultCountryCode + digits;
    } else if (digits.length === 11 && digits.startsWith('0')) {
        e164 = defaultCountryCode + digits.slice(1);
    } else if (
        digits.startsWith(defaultCountryCode) &&
        digits.length === defaultCountryCode.length + 10
    ) {
        e164 = digits;
    } else {
        return null;
    }

    // E.164 allows at most 15 digits; nothing real is shorter than 8.
    if (e164.length < 8 || e164.length > 15 || e164.startsWith('0'))
        return null;
    if (e164.startsWith('91') && !/^91[6-9]\d{9}$/.test(e164)) return null;
    return `+${e164}`;
}

/** "+919876543210" -> "+91******3210", for logs. */
export function maskPhone(phone: string): string {
    return phone.length <= 6
        ? '***'
        : `${phone.slice(0, 3)}${'*'.repeat(phone.length - 7)}${phone.slice(-4)}`;
}
