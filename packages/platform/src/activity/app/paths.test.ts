import { describe, expect, it } from 'vitest';
import { cleanActivityPath } from './paths';

const ROUTES = ['/sign', '/sign/p', '/apply/status', '/pay', '/job', '/proposal', '/owner-invite', '/tenant-invite', '/reset-password'];
const clean = (p: string) => cleanActivityPath(p, ROUTES);

describe('cleanActivityPath (QA QM-PC-01)', () => {
  it('blanks the token of every emailed link, however deep the page', () => {
    expect(clean('/sign/p/ABCSECRET123/document/5')).toBe('/sign/p/…/document/5');
    expect(clean('/sign/p/ABCSECRET123')).toBe('/sign/p/…');
    expect(clean('/sign/TOK1')).toBe('/sign/…');
    expect(clean('/apply/status/TOK2')).toBe('/apply/status/…');
    expect(clean('/pay/TOK3/receipt')).toBe('/pay/…/receipt');
    expect(clean('/owner-invite/TOK4')).toBe('/owner-invite/…');
    expect(clean('https://property.renthatch.org/job/TOK5?x=1')).toBe('/job/…?x=1');
  });
  it('leaves other addresses alone and blanks secret query values', () => {
    expect(clean('/mg-demo/leasing')).toBe('/mg-demo/leasing');
    expect(clean('/sign')).toBe('/sign');
    expect(clean('/mg-demo/rent?email=a@b.c&tab=open&token=zz')).toBe('/mg-demo/rent?email=…&tab=open&token=…');
    expect(cleanActivityPath(null, ROUTES)).toBeNull();
  });
});
