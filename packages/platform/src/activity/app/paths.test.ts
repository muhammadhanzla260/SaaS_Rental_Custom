import { describe, expect, it } from 'vitest';
import { cleanActivityPath } from './paths';

const ROUTES = ['/sign', '/sign/p', '/apply/status', '/pay', '/job', '/proposal', '/owner-invite', '/tenant-invite', '/reset-password', '/invite'];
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
  it('blanks a link token carried in another address, such as sign-in ?next= (QA AM-P-03)', () => {
    expect(clean('/sign-in?next=/invite/SECRETTOKEN123&email=a@b.c')).toBe('/sign-in?next=/invite/…&email=…');
    expect(clean('/sign-in?next=%2Fsign%2Fp%2FTOK9%2Fdocument%2F2')).toBe('/sign-in?next=/sign/p/…/document/2');
    expect(clean('/sign-in?next=/mg-demo/rent')).toBe('/sign-in?next=/mg-demo/rent');
    expect(clean('/sign-in?next=/pay/TOK?next=/pay/TOK2')).not.toContain('TOK');
  });
});
