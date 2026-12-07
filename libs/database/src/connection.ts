/**
 * Connection settings for the MariaDB driver adapter, read from the same DATABASE_URL the Prisma CLI uses,
 * so the two can't point at different databases.
 */
export function databaseConnection(
    env: Record<string, string | undefined> = process.env,
) {
    const raw = env.DATABASE_URL;
    if (!raw)
        throw new Error('Missing required environment variable: DATABASE_URL');

    // Errors never quote the value: it holds the password.
    const invalid = () =>
        new Error(
            'DATABASE_URL must look like mysql://USER:PASSWORD@HOST:3306/DATABASE',
        );
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw invalid();
    }
    const database = decodeURIComponent(url.pathname.slice(1));
    if (
        url.protocol !== 'mysql:' ||
        !url.hostname ||
        !url.username ||
        !database
    )
        throw invalid();

    return {
        host: url.hostname,
        port: url.port ? Number(url.port) : 3306,
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        database,
        // Only for a local MySQL 8 whose user signs in with caching_sha2_password over a plain connection.
        // Left off by default, because it trusts the server's key without checking it (see .env.example).
        allowPublicKeyRetrieval: env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === 'true',
        connectTimeout: 5000,
    };
}
