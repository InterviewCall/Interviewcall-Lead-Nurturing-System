// Failures that happen before a connection exists, so the request cannot have reached the provider.
const NEVER_CONNECTED = new Set([
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ENETUNREACH',
    'EHOSTUNREACH',
    'UND_ERR_CONNECT_TIMEOUT',
]);

function errorCodes(error: unknown, depth = 0): string[] {
    if (typeof error !== 'object' || error === null || depth > 4) return [];
    const { code, cause, errors } = error as {
        code?: unknown;
        cause?: unknown;
        errors?: unknown;
    };
    return [
        ...(typeof code === 'string' ? [code] : []),
        ...(Array.isArray(errors)
            ? errors.flatMap((inner) => errorCodes(inner, depth + 1))
            : []),
        ...errorCodes(cause, depth + 1),
    ];
}

/** True only when every sign says no connection was made. Anything else might have delivered the request. */
export function neverConnected(error: unknown): boolean {
    const codes = errorCodes(error);
    return codes.length > 0 && codes.every((code) => NEVER_CONNECTED.has(code));
}
