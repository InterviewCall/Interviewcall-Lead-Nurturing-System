import argon2 from 'argon2';

// OWASP's argon2id minimum: 19 MiB, 2 passes, 1 lane. Stored hashes carry their own
// parameters, so raising these later only affects new hashes.
export const ARGON2_OPTIONS = {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
} as const;
