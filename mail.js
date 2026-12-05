// Sends mail through the Gmail API (OAuth refresh token for the sending account).
const FROM = process.env.MAIL_FROM || 'karan@gochannellaunch.com';
const FROM_NAME = process.env.MAIL_FROM_NAME || 'Karan Jaipal';

async function accessToken() {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: process.env.GMAIL_CLIENT_ID,
      client_secret: process.env.GMAIL_CLIENT_SECRET,
      refresh_token: process.env.GMAIL_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(30000),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('token: ' + JSON.stringify(j));
  return j.access_token;
}

const b64 = s => Buffer.from(s, 'utf8').toString('base64');
const header = s => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const wrap = s => s.replace(/.{1,76}/g, '$&\r\n');

export async function sendMail({ to, cc, subject, text, attachment }) {
  if (!process.env.GMAIL_REFRESH_TOKEN) throw new Error('email not configured (GMAIL_* env vars missing)');
  const boundary = 'b_' + Math.random().toString(36).slice(2);
  const lines = [
    `From: ${header(FROM_NAME)} <${FROM}>`,
    `To: ${to}`,
    cc ? `Cc: ${cc}` : null,
    `Subject: ${header(subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(b64(text)),
  ].filter(l => l !== null);
  if (attachment) {
    lines.push(
      `--${boundary}`,
      `Content-Type: application/pdf; name="${attachment.filename}"`,
      `Content-Disposition: attachment; filename="${attachment.filename}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrap(attachment.content.toString('base64')),
    );
  }
  lines.push(`--${boundary}--`, '');
  const raw = Buffer.from(lines.join('\r\n')).toString('base64url');
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw }),
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw new Error(`gmail ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}
