import { config } from 'dotenv'; import { resolve } from 'node:path'; import { createDb } from '@rental/db';
config({ path: resolve(import.meta.dirname, '../../../..', process.env.REBRAND_ENV ?? '.env'), quiet: true });
const { client: sql } = createDb(process.env.DATABASE_URL_OWNER!, { max: 1 });
console.log(await sql`select t.slug, pa.provider, pa.connection_mode, pa.key_mode, pa.location_id is null as org, (pa.publishable_key is not null) as pk, (pa.secret_enc is not null) as sk, pa.stripe_account_id is not null as acct from payment_accounts pa join tenants t on t.id = pa.tenant_id`);
await sql.end();
