/** Property message wording filled in: plain text, and a simple email whose main link is a button. */
import { PROPERTY_DEFAULT_TEMPLATES, type PropertyChannel, type PropertyMessageType } from './messages';

const BUTTONS: Record<string, string> = {
  pay_link: 'Pay now',  agreement_link: 'Read and sign', sign_link: 'Read and sign', invite_link: 'Open my account', job_link: 'Open the job', status_link: 'See my application', portal_link: 'Open my account', 'alert.link': 'Open it',
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const linked = (s: string) => esc(s).replace(/https?:\/\/[^\s<]*[^\s<.,)]/g, (u) => `<a href="${u}" style="color:#2C4FE0;word-break:break-all">${u}</a>`).replace(/\n/g, '<br>');
const isHttp = (s: string | undefined) => !!s && /^https?:\/\//.test(s);

export type Rendered = { subject: string; text: string; html: string };

/** Null when the type has no wording for that channel. An unknown field is left blank, never shown as {field}. */
export function renderPropertyMessage(type: string, channel: PropertyChannel, fields: Record<string, string>, business: string): Rendered | null {
  const t = PROPERTY_DEFAULT_TEMPLATES[type as PropertyMessageType]?.[channel];
  if (!t) return null;
  // No phone on file: "call us", not "call" and a gap.
  const fill = (s: string) => (fields['org.phone'] ? s : s.replace(/\b(call) \{org\.phone\}/gi, '$1 us')).replace(/\{([a-z_.]+)\}/g, (_, k: string) => fields[k] ?? '');
  const tidy = (s: string) => s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const subject = fill(t.subject).replace(/\s+/g, ' ').trim();
  const text = tidy(fill(t.body));
  if (channel === 'sms') return { subject, text, html: '' };
  const key = Object.keys(BUTTONS).find((k) => t.body.includes(`{${k}}`) && isHttp(fields[k]));
  const blocks = t.body.split(/\n{2,}/).map((para) => {
    const button = key && para.includes(`{${key}}`)
      ? `<p style="margin:6px 0 22px"><a href="${esc(fields[key]!)}" style="display:inline-block;background:#2C4FE0;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:10px">${BUTTONS[key]}</a></p>`
      : '';
    const body = tidy(fill(button ? para.replaceAll(`{${key}}`, '') : para)).replace(/:$/, button ? '.' : ':');
    return (body ? `<p style="font-size:15px;line-height:1.55;color:#353C48;margin:0 0 12px">${linked(body)}</p>` : '') + button;
  }).join('');
  const html = `<!doctype html><html><body style="margin:0;background:#F3F4F6;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#10131A">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border:1px solid #E2E5EA;border-radius:18px"><tr><td style="padding:28px 28px 16px">
<p style="font-weight:700;font-size:15px;margin:0 0 16px">${esc(business)}</p>${blocks}</td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html };
}
