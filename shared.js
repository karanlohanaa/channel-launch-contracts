import crypto from 'node:crypto';

export const OWNER = { name: 'Karan Jaipal', title: 'Owner', company: 'Channel Launch LLC' };

export const sha256 = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

export const fmtUtc = d => (d ? new Date(d).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '');
export const fmtDate = d =>
  new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

export const esc = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
