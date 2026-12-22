/** The cookie that holds this browser's secret once it confirmed the signing code (QA DR-10). One per link: its path is the link. */
export const SIGN_BROWSER_COOKIE = 'rh_sign_browser';
export const signCookiePath = (token: string) => `/sign/p/${token}`;
