import type { SnsFetch } from './sns-verifier.js';

const MAX_BYTES = 64 * 1024;

/**
 * Fetches a small text file from an SNS address: the signing certificate, or a subscription confirmation. It
 * never follows a redirect, gives up after five seconds, and refuses anything large, because the address came
 * from a message that has not been trusted yet.
 */
export const fetchSnsText: SnsFetch = async (url) => {
    const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_BYTES) throw new Error('The response is too large');
    return text;
};
