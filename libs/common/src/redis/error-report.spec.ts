import { throttledErrorReporter } from './error-report.js';

describe('throttledErrorReporter', () => {
    it('reports the same problem once a minute, and a new problem at once', () => {
        const reported: string[] = [];
        let time = 0;
        const onError = throttledErrorReporter(
            (message) => reported.push(message),
            () => time,
        );

        onError(new Error('connect ECONNREFUSED'));
        time = 30_000;
        onError(new Error('connect ECONNREFUSED'));
        onError(new Error('Connection is closed.'));
        time = 60_000;
        onError(new Error('connect ECONNREFUSED'));

        expect(reported).toEqual([
            'connect ECONNREFUSED',
            'Connection is closed.',
            'connect ECONNREFUSED',
        ]);
    });

    it('falls back to the error code when there is no message', () => {
        const reported: string[] = [];
        throttledErrorReporter((message) => reported.push(message))(
            Object.assign(new Error(''), { code: 'ECONNREFUSED' }),
        );
        expect(reported).toEqual(['ECONNREFUSED']);
    });
});
