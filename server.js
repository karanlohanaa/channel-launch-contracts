import express from 'express';
import crypto from 'node:crypto';
import { marked } from 'marked';
import { init, query } from './db.js';
import { buildPdf } from './pdf.js';
import { sendMail } from './mail.js';
import { OWNER, sha256, fmtUtc, fmtDate, esc } from './shared.js';

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || ''; // empty = admin locked until it is set
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const NOTIFY = process.env.NOTIFY_EMAIL || 'karan@gochannellaunch.com';

const app = express();
app.disable('x-powered-by');
app.use(express.urlencoded({ extended: false, limit: '2mb' }));
const STATIC = { 'style.css': 'text/css', 'sign.js': 'text/javascript' };
app.get('/static/:f', (req, res) => {
  if (!STATIC[req.params.f]) return res.status(404).end();
  res.type(STATIC[req.params.f]).set('Cache-Control', 'public, max-age=3600').sendFile(req.params.f, { root: import.meta.dirname });
});
app.use((req, res, next) => {
  res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
  next();
});

// ---------- helpers ----------
const page = (title, body, extra = '') => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>
<link rel="stylesheet" href="/static/style.css">${extra}</head><body>${body}</body></html>`;

const badge = s => `<span class="badge ${esc(s)}">${esc(s)}</span>`;

function clientIp(req) {
  const h = req.headers;
  const xff = String(h['x-forwarded-for'] || '').split(',')[0].trim();
  return String(h['true-client-ip'] || h['cf-connecting-ip'] || xff || req.socket.remoteAddress || '').trim();
}

function titleOf(text) {
  const m = text.match(/^\s*#{1,3}\s+(.+)$/m);
  return (m ? m[1].replace(/[*_`]/g, '').trim() : 'Agreement').slice(0, 150);
}

// Signed admin cookie (12h)
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
function isAdmin(req) {
  const m = String(req.headers.cookie || '').match(/(?:^|;\s*)adm=([^;]+)/);
  if (!m) return false;
  const [exp, mac] = decodeURIComponent(m[1]).split('.');
  if (!exp || !mac || Number(exp) < Date.now()) return false;
  const good = sign('admin:' + exp);
  return mac.length === good.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good));
}
const requireAdmin = (req, res, next) => (isAdmin(req) ? next() : res.redirect('/admin/login'));

// ---------- client signing page ----------
const ownerBlock = c => `
<div class="party">
  <div class="party-label">${esc(OWNER.company)}</div>
  <div class="sig-typed">${esc(OWNER.name)}</div>
  <div class="party-meta">${esc(OWNER.name)}, ${esc(OWNER.title)}<br>Date: ${esc(fmtDate(c.created_at))}</div>
</div>`;

app.get('/c/:token', async (req, res) => {
  const { rows } = await query('SELECT * FROM contracts WHERE token = $1', [req.params.token]);
  const c = rows[0];
  if (!c) return res.status(404).send(page('Not found', '<main class="wrap"><h1>Link not found</h1><p>This link is not valid. Please check the link you were sent.</p></main>'));
  if (c.status === 'sent') {
    await query("UPDATE contracts SET status = 'viewed', first_viewed_at = now() WHERE id = $1 AND status = 'sent'", [c.id]);
    c.first_viewed_at = new Date();
  }
  const contractHtml = marked.parse(c.contract_text);

  if (c.status === 'signed') {
    return res.send(page(c.title, `<main class="wrap">
      <div class="notice ok">This agreement was signed on ${esc(fmtUtc(c.signed_at))}. A copy was emailed to ${esc(c.client_email)}.</div>
      <a class="btn" href="/c/${esc(c.token)}/pdf">Download signed PDF</a>
      <article class="contract">${contractHtml}</article>
      <section class="sigs"><h2>Signatures</h2>${ownerBlock(c)}
        <div class="party">
          <div class="party-label">Client: ${esc(c.business_name)}</div>
          ${c.signature_png ? `<img class="sig-img" alt="Drawn signature" src="${esc(c.signature_png)}">` : ''}
          <div class="sig-typed">${esc(c.signer_name)}</div>
          <div class="party-meta">${esc(c.signer_name)}<br>${esc(c.business_address).replace(/\n/g, '<br>')}<br>Signed: ${esc(fmtUtc(c.signed_at))}</div>
        </div>
      </section>
      <section class="audit"><h3>Audit trail</h3>
        <p>Signer IP: ${esc(c.signer_ip)}<br>Browser: ${esc(c.signer_user_agent)}<br>SHA-256 of contract text: <code>${esc(c.signed_hash)}</code></p>
      </section></main>`));
  }

  res.send(page(c.title, `<main class="wrap">
    <p class="hello">Hi ${esc(c.client_name)}, please read the agreement below and sign at the bottom.</p>
    <article class="contract">${contractHtml}</article>
    <section class="sigs"><h2>Signatures</h2>${ownerBlock(c)}</section>
    <form id="signform" class="signform" method="post" action="/c/${esc(c.token)}/sign">
      <h2>Your details</h2>
      <label>Legal business name<input name="business_name" required maxlength="200" autocomplete="organization"></label>
      <label>Business address<textarea name="business_address" required maxlength="500" rows="3" autocomplete="street-address"></textarea></label>
      <label>Type your full name (signature)<input name="signer_name" required maxlength="120" autocomplete="name" class="typed-input"></label>
      <div class="padwrap">
        <div class="padhead"><span>Draw your signature <em>(optional)</em></span><button type="button" id="clearpad" class="link">Clear</button></div>
        <canvas id="pad"></canvas>
      </div>
      <input type="hidden" name="signature_png" id="signature_png">
      <input type="hidden" name="hash" value="${esc(c.contract_hash)}">
      <label class="check"><input type="checkbox" name="agree" value="yes" required>
        <span>I have read and agree to this agreement, and I agree to sign it electronically.</span></label>
      <button class="btn big" type="submit" id="submitbtn">Sign agreement</button>
      <p class="fine">When you sign, we record the date and time (UTC), your IP address, your browser, and a fingerprint (SHA-256) of the exact text above.</p>
    </form></main>`, '<script defer src="/static/sign.js"></script>'));
});

app.post('/c/:token/sign', async (req, res) => {
  const b = req.body;
  const { rows } = await query('SELECT * FROM contracts WHERE token = $1', [req.params.token]);
  const c = rows[0];
  if (!c) return res.status(404).send('Not found');
  if (c.status === 'signed') return res.redirect(303, `/c/${c.token}`);

  const fail = msg => res.status(400).send(page('Error', `<main class="wrap"><div class="notice err">${esc(msg)}</div><a class="btn" href="/c/${esc(c.token)}">Go back</a></main>`));
  const business = String(b.business_name || '').trim().slice(0, 200);
  const address = String(b.business_address || '').trim().slice(0, 500);
  const name = String(b.signer_name || '').trim().slice(0, 120);
  if (!business || !address || !name) return fail('Please fill in your business name, address and full name.');
  if (b.agree !== 'yes') return fail('Please tick the box to agree to the agreement.');

  // The hash must match the exact stored text that was shown.
  const hash = sha256(c.contract_text);
  if (b.hash !== hash || hash !== c.contract_hash) return fail('The agreement changed since you opened it. Please reload the page and try again.');

  let png = String(b.signature_png || '');
  if (png && (!png.startsWith('data:image/png;base64,') || png.length > 700000)) png = '';

  // Atomic claim: only one signature can ever succeed.
  const upd = await query(
    `UPDATE contracts SET status = 'signed', signed_at = now(), business_name = $2, business_address = $3,
       signer_name = $4, signature_png = $5, signer_ip = $6, signer_forwarded_for = $7, signer_user_agent = $8,
       signed_hash = $9, first_viewed_at = COALESCE(first_viewed_at, now())
     WHERE id = $1 AND status <> 'signed' RETURNING *`,
    [c.id, business, address, name, png || null, clientIp(req), String(req.headers['x-forwarded-for'] || ''),
      String(req.headers['user-agent'] || '').slice(0, 500), hash],
  );
  const signed = upd.rows[0];
  if (!signed) return res.redirect(303, `/c/${c.token}`);

  try {
    const pdf = await buildPdf(signed);
    await query('UPDATE contracts SET pdf = $2 WHERE id = $1', [c.id, pdf]);
    await emailSigned({ ...signed, pdf });
  } catch (e) {
    console.error('post-sign step failed', c.id, e);
    await query('UPDATE contracts SET email_status = $2 WHERE id = $1', [c.id, 'failed: ' + String(e.message).slice(0, 200)]);
  }
  res.redirect(303, `/c/${c.token}`);
});

async function emailSigned(c) {
  const filename = `${c.title} - ${c.business_name}.pdf`.replace(/[^\w .,()&-]+/g, '').slice(0, 120);
  try {
    await sendMail({
      to: c.client_email,
      cc: NOTIFY,
      subject: `Signed: ${c.title} - ${c.business_name}`,
      text: `Hi ${c.client_name},\n\nThank you for signing. Your signed copy of "${c.title}" is attached.\n\nYou can also view it any time here: ${BASE_URL}/c/${c.token}\n\n${OWNER.name}\n${OWNER.company}\n`,
      attachment: { filename, content: Buffer.from(c.pdf) },
    });
    await query('UPDATE contracts SET email_status = $2 WHERE id = $1', [c.id, 'sent ' + fmtUtc(new Date())]);
  } catch (e) {
    console.error('email failed', c.id, e);
    await query('UPDATE contracts SET email_status = $2 WHERE id = $1', [c.id, 'failed: ' + String(e.message).slice(0, 200)]);
  }
}

async function sendPdf(res, c) {
  if (!c || !c.pdf) return res.status(404).send('Not available');
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="CL-${c.id}-signed.pdf"` });
  res.send(Buffer.from(c.pdf));
}

app.get('/c/:token/pdf', async (req, res) => {
  const { rows } = await query("SELECT id, pdf FROM contracts WHERE token = $1 AND status = 'signed'", [req.params.token]);
  sendPdf(res, rows[0]);
});

// ---------- admin ----------
app.get('/admin/login', (req, res) => {
  res.send(page('Admin login', `<main class="wrap narrow"><h1>Contracts admin</h1>
    ${req.query.e ? '<div class="notice err">Wrong password.</div>' : ''}
    <form method="post" action="/admin/login" class="signform"><label>Password<input type="password" name="password" required autofocus></label>
    <button class="btn big">Log in</button></form></main>`));
});

app.post('/admin/login', (req, res) => {
  const a = Buffer.from(sha256(String(req.body.password || '')));
  const b = Buffer.from(sha256(ADMIN_PASSWORD));
  if (ADMIN_PASSWORD.length < 8 || !crypto.timingSafeEqual(a, b)) return setTimeout(() => res.redirect('/admin/login?e=1'), 800);
  const exp = String(Date.now() + 12 * 3600 * 1000);
  const secure = BASE_URL.startsWith('https') ? '; Secure' : '';
  res.set('Set-Cookie', `adm=${exp}.${sign('admin:' + exp)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${secure}`);
  res.redirect('/admin');
});

app.post('/admin/logout', (req, res) => {
  res.set('Set-Cookie', 'adm=; Path=/; Max-Age=0').redirect('/admin/login');
});

app.get('/admin', requireAdmin, async (req, res) => {
  const { rows } = await query(
    `SELECT id, token, title, client_name, client_email, status, created_at, first_viewed_at, signed_at, business_name, email_status
     FROM contracts ORDER BY created_at DESC`,
  );
  const fresh = rows.find(r => String(r.id) === req.query.new);
  const tr = r => {
    const link = `${BASE_URL}/c/${r.token}`;
    return `<tr>
      <td><strong>${esc(r.client_name)}</strong><br><span class="muted">${esc(r.client_email)}</span><br><span class="muted">${esc(r.title)}</span></td>
      <td>${badge(r.status)}</td>
      <td class="muted small">Sent ${esc(fmtUtc(r.created_at))}${r.first_viewed_at ? `<br>Viewed ${esc(fmtUtc(r.first_viewed_at))}` : ''}${r.signed_at ? `<br>Signed ${esc(fmtUtc(r.signed_at))}` : ''}${r.email_status ? `<br>Email: ${esc(r.email_status)}` : ''}</td>
      <td class="actions"><button type="button" class="link" data-copy="${esc(link)}">Copy link</button>
        ${r.status === 'signed' ? `<a href="/admin/c/${r.id}/pdf" target="_blank">PDF</a>
        <form method="post" action="/admin/c/${r.id}/resend"><button class="link">Resend email</button></form>` : ''}</td></tr>`;
  };
  res.send(page('Contracts', `<main class="wrap wide">
    <div class="topbar"><h1>Contracts</h1><form method="post" action="/admin/logout"><button class="link">Log out</button></form></div>
    ${fresh ? `<div class="notice ok">Link for ${esc(fresh.client_name)} is ready:<br><input class="linkbox" readonly value="${esc(BASE_URL + '/c/' + fresh.token)}" onclick="this.select()">
      <button type="button" class="btn" data-copy="${esc(BASE_URL + '/c/' + fresh.token)}">Copy link</button></div>` : ''}
    <details class="newbox" ${rows.length ? '' : 'open'}><summary>+ New contract</summary>
      <form method="post" action="/admin/new" class="signform">
        <label>Client name<input name="client_name" required maxlength="120"></label>
        <label>Client email<input name="client_email" type="email" required maxlength="200"></label>
        <label>Contract text (markdown)<textarea name="contract_text" required rows="14" placeholder="# Service Agreement&#10;&#10;Paste the contract here..."></textarea></label>
        <p class="fine">Your side is pre-signed as ${esc(OWNER.name)}, ${esc(OWNER.title)}, ${esc(OWNER.company)} with today's date.</p>
        <button class="btn big">Create private link</button>
      </form></details>
    <table class="list"><thead><tr><th>Client</th><th>Status</th><th>Activity (UTC)</th><th></th></tr></thead>
    <tbody>${rows.map(tr).join('') || '<tr><td colspan="4" class="muted">No contracts yet.</td></tr>'}</tbody></table>
    </main>
    <script>document.addEventListener('click',e=>{const b=e.target.closest('[data-copy]');if(!b)return;navigator.clipboard.writeText(b.dataset.copy);const t=b.textContent;b.textContent='Copied';setTimeout(()=>b.textContent=t,1500);});</script>`));
});

app.post('/admin/new', requireAdmin, async (req, res) => {
  const name = String(req.body.client_name || '').trim();
  const email = String(req.body.client_email || '').trim();
  const text = String(req.body.contract_text || '').replace(/\r\n/g, '\n').trim() + '\n';
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || text.trim().length < 20) return res.status(400).send('Name, a valid email and the contract text are required.');
  const token = crypto.randomBytes(32).toString('base64url');
  const { rows } = await query(
    'INSERT INTO contracts (token, title, client_name, client_email, contract_text, contract_hash) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [token, titleOf(text), name, email, text, sha256(text)],
  );
  res.redirect(303, `/admin?new=${rows[0].id}`);
});

app.get('/admin/c/:id/pdf', requireAdmin, async (req, res) => {
  const { rows } = await query('SELECT id, pdf FROM contracts WHERE id = $1', [Number(req.params.id) || 0]);
  sendPdf(res, rows[0]);
});

app.post('/admin/c/:id/resend', requireAdmin, async (req, res) => {
  const { rows } = await query("SELECT * FROM contracts WHERE id = $1 AND status = 'signed'", [Number(req.params.id) || 0]);
  const c = rows[0];
  if (c) {
    if (!c.pdf) {
      c.pdf = await buildPdf(c);
      await query('UPDATE contracts SET pdf = $2 WHERE id = $1', [c.id, c.pdf]);
    }
    await emailSigned(c);
  }
  res.redirect(303, '/admin');
});

app.get('/', (req, res) => res.redirect('/admin'));
app.get('/healthz', (req, res) => res.send('ok'));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send('Something went wrong. Please try again.');
});

await init();
app.listen(PORT, () => console.log(`contract-sign on ${BASE_URL}`));
