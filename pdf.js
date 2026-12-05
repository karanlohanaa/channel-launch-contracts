import PDFDocument from 'pdfkit';
import { marked } from 'marked';
import { OWNER, fmtDate, fmtUtc } from './shared.js';

const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
// Standard PDF fonts only cover Windows-1252; swap anything else for a safe character.
const W1252 = /[^\x09\x0a\x0d\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/g;
const clean = s => String(s ?? '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, m => ENT[m]).replace(W1252, '?');

const FONT = { r: 'Helvetica', b: 'Helvetica-Bold', i: 'Helvetica-Oblique', bi: 'Helvetica-BoldOblique' };
const fontFor = (bold, italic) => FONT[(bold ? 'b' : '') + (italic ? 'i' : '') || 'r'];

// Flatten inline tokens into [{text, bold, italic}] runs.
function runs(tokens, bold = false, italic = false, out = []) {
  for (const t of tokens || []) {
    if (t.type === 'strong') runs(t.tokens, true, italic, out);
    else if (t.type === 'em') runs(t.tokens, bold, true, out);
    else if (t.type === 'br') out.push({ text: '\n', bold, italic });
    else if (t.tokens && t.type !== 'codespan') runs(t.tokens, bold, italic, out);
    else out.push({ text: clean(t.text ?? t.raw ?? ''), bold, italic });
  }
  return out;
}

function writeRuns(doc, rs, opts = {}) {
  const list = rs.filter(r => r.text !== '');
  if (!list.length) return;
  list.forEach((r, i) => {
    doc.font(fontFor(r.bold, r.italic)).text(r.text, { ...opts, continued: i < list.length - 1 });
    if (i === 0) { delete opts.indent; }
  });
}

function blocks(doc, tokens, indent = 0) {
  const X = doc.page.margins.left + indent;
  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right - indent;
  for (const t of tokens) {
    switch (t.type) {
      case 'heading': {
        const size = [0, 18, 15, 13, 12, 11, 11][t.depth];
        doc.moveDown(0.4).fontSize(size);
        writeRuns(doc, runs(t.tokens, true), { width, align: t.depth === 1 ? 'center' : 'left' });
        doc.fontSize(10.5).moveDown(0.3);
        break;
      }
      case 'paragraph':
        doc.x = X;
        writeRuns(doc, runs(t.tokens), { width, lineGap: 2 });
        doc.moveDown(0.5);
        break;
      case 'list':
        t.items.forEach((item, n) => {
          const mark = t.ordered ? `${(t.start || 1) + n}.` : '•';
          const y = doc.y;
          doc.font(FONT.r).text(mark, X, y, { width: 18 });
          doc.y = y;
          const inner = item.tokens.map(x => (x.type === 'text' ? { ...x, type: 'paragraph', tokens: x.tokens || [{ type: 'text', text: x.text }] } : x));
          blocks(doc, inner, indent + 18);
          doc.moveDown(-0.3);
        });
        doc.moveDown(0.4);
        break;
      case 'blockquote':
        blocks(doc, t.tokens, indent + 14);
        break;
      case 'code':
        doc.x = X;
        doc.font('Courier').fontSize(9).text(clean(t.text), { width }).fontSize(10.5).moveDown(0.5);
        break;
      case 'hr': {
        doc.moveDown(0.3);
        const y = doc.y;
        doc.moveTo(X, y).lineTo(X + width, y).strokeColor('#bbbbbb').stroke().strokeColor('black');
        doc.moveDown(0.6);
        break;
      }
      case 'table': {
        const row = cells => cells.map(c => clean(runs(c.tokens).map(r => r.text).join(''))).join('   |   ');
        doc.x = X;
        doc.font(FONT.b).text(row(t.header), { width });
        t.rows.forEach(r => doc.font(FONT.r).text(row(r), { width }));
        doc.moveDown(0.5);
        break;
      }
      case 'html':
        doc.x = X;
        doc.font(FONT.r).text(clean(t.text.replace(/<[^>]+>/g, '')), { width });
        break;
      case 'space':
        break;
      default:
        if (t.text) { doc.x = X; doc.font(FONT.r).text(clean(t.text), { width }); }
    }
  }
  doc.x = doc.page.margins.left;
}

function label(doc, k, v) {
  doc.font(FONT.b).fontSize(9.5).text(k + ': ', { continued: true }).font(FONT.r).text(clean(v));
}

export function buildPdf(c) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margins: { top: 56, bottom: 56, left: 60, right: 60 }, info: { Title: c.title, Author: OWNER.company } });
    const chunks = [];
    doc.on('data', d => chunks.push(d));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(10.5);
    blocks(doc, marked.lexer(c.contract_text));

    // Signatures
    doc.addPage();
    doc.font(FONT.b).fontSize(15).text('Signatures').moveDown(0.8);

    doc.font(FONT.b).fontSize(11).text(OWNER.company).moveDown(0.3);
    doc.font('Times-Italic').fontSize(22).text(OWNER.name);
    doc.moveTo(doc.x, doc.y + 2).lineTo(doc.x + 240, doc.y + 2).stroke().moveDown(0.4);
    label(doc, 'Name', OWNER.name);
    label(doc, 'Title', OWNER.title);
    label(doc, 'Date', fmtDate(c.created_at));
    doc.moveDown(1.2);

    doc.font(FONT.b).fontSize(11).text('Client: ' + clean(c.business_name)).moveDown(0.3);
    if (c.signature_png) {
      try {
        const img = doc.openImage(Buffer.from(c.signature_png.split(',')[1], 'base64'));
        const s = Math.min(240 / img.width, 80 / img.height);
        const x = doc.x, y = doc.y;
        doc.image(img, x, y, { width: img.width * s, height: img.height * s });
        doc.x = x;
        doc.y = y + img.height * s + 4;
      } catch { /* bad image: typed signature below still stands */ }
    }
    doc.font('Times-Italic').fontSize(22).text(clean(c.signer_name));
    doc.moveTo(doc.x, doc.y + 2).lineTo(doc.x + 240, doc.y + 2).stroke().moveDown(0.4);
    label(doc, 'Name', c.signer_name);
    label(doc, 'Legal business name', c.business_name);
    label(doc, 'Address', String(c.business_address).replace(/\s*\n\s*/g, ', '));
    label(doc, 'Email', c.client_email);
    label(doc, 'Date signed', fmtUtc(c.signed_at));
    doc.moveDown(1.5);

    // Audit trail
    doc.font(FONT.b).fontSize(13).text('Audit trail').moveDown(0.5);
    label(doc, 'Document ID', `CL-${c.id}`);
    label(doc, 'Link created (sent)', fmtUtc(c.created_at));
    label(doc, 'First viewed', c.first_viewed_at ? fmtUtc(c.first_viewed_at) : '-');
    label(doc, 'Signed', fmtUtc(c.signed_at));
    label(doc, 'Signer IP address', c.signer_ip);
    label(doc, 'Browser', c.signer_user_agent);
    label(doc, 'Agreement', 'Signer checked "I have read and agree to this agreement" and consented to sign electronically');
    doc.font(FONT.b).fontSize(9.5).text('SHA-256 of contract text shown to signer:');
    doc.font('Courier').fontSize(9).text(c.signed_hash);
    doc.end();
  });
}
