/** "  aRIJIT ganguly" -> "Arijit", as WorkR greets people today. */
export function firstName(fullName: string): string {
    const first = fullName.trim().split(/\s+/)[0] ?? '';
    return first
        ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase()
        : '';
}

/** The sequence's page with `utm_content` naming the message, so a visit can be traced back to it. */
export function stepLink(linkUrl: string, utmContent: string): string {
    const url = new URL(linkUrl);
    url.searchParams.set('utm_content', utmContent);
    return url.toString();
}

/** The values for an AiSensy campaign's placeholders, in the order the campaign expects them. */
export function campaignParams(
    names: readonly string[],
    variables: Readonly<Record<string, string>>,
): string[] {
    return names.map((name) => {
        const value = variables[name];
        // An empty placeholder would be rejected by AiSensy, so say which one is missing.
        if (!value)
            throw new Error(`No value for WhatsApp parameter "${name}"`);
        return value;
    });
}
