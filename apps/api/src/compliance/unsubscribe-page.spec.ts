import {
    confirmPage,
    donePage,
    invalidPage,
    testPage,
} from './unsubscribe-page.js';

describe('unsubscribe pages', () => {
    it('asks for a click, and posts back to the same address', () => {
        const html = confirmPage('a***@example.com', '/api/v1/u/12.abc');
        expect(html).toContain('<form method="post" action="/api/v1/u/12.abc">');
        expect(html).toContain('a***@example.com');
        expect(html).toContain('noindex');
    });

    it('escapes everything it prints', () => {
        const html = confirmPage('<script>alert(1)</script>', '/u/"><x');
        expect(html).not.toContain('<script>alert(1)</script>');
        expect(html).toContain('&lt;script&gt;');
        expect(html).not.toContain('action="/u/"><x');
        expect(donePage('<b>x</b>')).not.toContain('<b>x</b>');
    });

    it('uses no scripts at all', () => {
        for (const html of [
            confirmPage('a***@x.com', '/u/1'),
            donePage('a***@x.com'),
            testPage(),
            invalidPage(),
        ])
            expect(html).not.toMatch(/<script/i);
    });

    it('says plainly when it was a test email, and when the link is bad', () => {
        expect(testPage()).toContain('test email');
        expect(invalidPage()).toContain('does not work');
    });
});
