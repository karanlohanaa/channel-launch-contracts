// Postgres (Render) when DATABASE_URL is set; otherwise an embedded Postgres (PGlite) for local testing.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS contracts (
  id SERIAL PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  client_name TEXT NOT NULL,
  client_email TEXT NOT NULL,
  contract_text TEXT NOT NULL,
  contract_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  first_viewed_at TIMESTAMPTZ,
  signed_at TIMESTAMPTZ,
  business_name TEXT,
  business_address TEXT,
  signer_name TEXT,
  signature_png TEXT,
  signer_ip TEXT,
  signer_forwarded_for TEXT,
  signer_user_agent TEXT,
  signed_hash TEXT,
  pdf BYTEA,
  email_status TEXT
);`;

let q;

export async function init() {
  if (process.env.DATABASE_URL) {
    const { default: pg } = await import('pg');
    const url = process.env.DATABASE_URL;
    const pool = new pg.Pool({
      connectionString: url,
      // Render's external URLs require SSL; the internal URL (same region) does not.
      ssl: /\.render\.com/.test(url) ? { rejectUnauthorized: false } : undefined,
    });
    q = (text, params) => pool.query(text, params);
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = new PGlite(process.env.LOCAL_DB_DIR || './.localdb');
    q = (text, params) => lite.query(text, params);
    console.log('Using local embedded database (.localdb)');
  }
  await q(SCHEMA);
}

export const query = (text, params = []) => q(text, params);
