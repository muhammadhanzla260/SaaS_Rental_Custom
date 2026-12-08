import 'server-only';
import { loginByEmail } from '@rental/platform';
import { db } from './db';

/** The login row for an email, or null. */
export const authUserByEmail = (email: string) => loginByEmail(db, email);
