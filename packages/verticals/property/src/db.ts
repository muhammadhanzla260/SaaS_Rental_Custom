/** The database types the property code uses: any product database (the property one in practice). */
import type { AnyDb, TxOf } from '@rental/platform-db';

export type Db = AnyDb;
export type Tx = TxOf<AnyDb>;
