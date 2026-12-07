export type Env = Record<string, string | undefined>;

/** Reads a whole number from the environment. An empty value means "not set". */
export function int(
    env: Env,
    name: string,
    fallback: number,
    min: number,
    max: number,
): number {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
        throw new Error(
            `${name} must be an integer between ${min} and ${max}, got: ${raw}`,
        );
    }
    return value;
}

/** Reads "true" or "false". Anything else is a mistake, not a false. */
export function bool(env: Env, name: string, fallback: boolean): boolean {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    throw new Error(`${name} must be "true" or "false", got: ${raw}`);
}
