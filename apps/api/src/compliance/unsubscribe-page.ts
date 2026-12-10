/**
 * The pages a person sees from the link in an email. Plain HTML from the API itself, with no scripts, so they
 * open instantly in any mail app's browser and need nothing from the dashboard.
 */

const escape = (value: string): string =>
    value.replace(
        /[&<>"']/g,
        (char) =>
            ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;',
            })[char]!,
    );

const frame = (title: string, body: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escape(title)}</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; box-sizing: border-box;
         font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1c1b1a; background: #f6f5f3; }
  main { width: 100%; max-width: 420px; background: #fff; border: 1px solid #e4e1db; border-radius: 12px; padding: 28px; }
  h1 { font-size: 20px; line-height: 1.3; margin: 0 0 12px; }
  p { margin: 0 0 16px; color: #4a4742; }
  strong { color: #1c1b1a; word-break: break-all; }
  button { font: inherit; font-weight: 600; color: #fff; background: #1c1b1a; border: 0; border-radius: 8px;
           padding: 12px 18px; cursor: pointer; width: 100%; }
  button:hover { background: #3a3835; }
  button:focus-visible { outline: 3px solid #8a8782; outline-offset: 2px; }
  .small { font-size: 14px; color: #77736d; margin: 16px 0 0; }
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;

/** Asks for one more click, so a mail scanner that opens every link in an email cannot unsubscribe anyone. */
export const confirmPage = (maskedEmail: string, action: string): string =>
    frame(
        'Unsubscribe',
        `<h1>Stop hearing from us?</h1>
<p>This will stop all further emails and WhatsApp messages to <strong>${escape(maskedEmail)}</strong>.</p>
<form method="post" action="${escape(action)}">
  <button type="submit">Yes, unsubscribe me</button>
</form>
<p class="small">If you did not mean to, close this page. Nothing has changed.</p>`,
    );

export const donePage = (maskedEmail: string): string =>
    frame(
        'You are unsubscribed',
        `<h1>You are unsubscribed</h1>
<p>We will not send any more emails or WhatsApp messages to <strong>${escape(maskedEmail)}</strong>.</p>
<p class="small">A message already on its way may still reach you in the next few minutes.</p>`,
    );

export const testPage = (): string =>
    frame(
        'Test email',
        `<h1>This was a test email</h1>
<p>It was sent from the dashboard to check how a message looks, so there is nothing to unsubscribe from. No one has been unsubscribed.</p>`,
    );

export const invalidPage = (): string =>
    frame(
        'Link not valid',
        `<h1>This link does not work</h1>
<p>It may have been copied incompletely. Open the link in the most recent email we sent you, or reply to that email and ask us to stop.</p>`,
    );
