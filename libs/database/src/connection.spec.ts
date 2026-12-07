import { databaseConnection } from './connection.js';

describe('databaseConnection', () => {
    it('reads the parts of DATABASE_URL, decoding the password', () => {
        expect(
            databaseConnection({
                DATABASE_URL:
                    'mysql://app:p%40ss%3Aword@db.internal:3307/lead_nurturing',
            }),
        ).toMatchObject({
            host: 'db.internal',
            port: 3307,
            user: 'app',
            password: 'p@ss:word',
            database: 'lead_nurturing',
            allowPublicKeyRetrieval: false,
        });
    });

    it('defaults the port and only fetches the public key when asked', () => {
        const config = databaseConnection({
            DATABASE_URL: 'mysql://root@localhost/x',
            DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'true',
        });
        expect(config).toMatchObject({
            port: 3306,
            password: '',
            allowPublicKeyRetrieval: true,
        });
    });

    it.each([
        '',
        'not a url',
        'postgres://a:b@c/d',
        'mysql://localhost/db',
        'mysql://root:secret@localhost',
    ])('rejects %j without repeating it', (value) => {
        expect(() => databaseConnection({ DATABASE_URL: value })).toThrow(
            /DATABASE_URL/,
        );
        try {
            databaseConnection({ DATABASE_URL: value });
        } catch (error) {
            expect(String(error)).not.toContain('secret');
        }
    });
});
