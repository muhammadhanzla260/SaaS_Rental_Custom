import 'server-only';
import { PROPERTY_ROLE_LABELS, type PropertyRole } from '@rental/property';
import { appUrl, platformEmail, sendPlatformEmailOrLink } from '@rental/messaging/platform-mail';

/** Staff invitation email; returns the link so the Team screen can offer "copy link" when platform email is not set up. */
export async function sendTeamInviteEmail(opts: { email: string; name?: string | null; role: PropertyRole; token: string; orgName: string; inviter: string }) {
  const url = appUrl(`/invite/${opts.token}`);
  const first = opts.name?.split(' ')[0];
  const role = PROPERTY_ROLE_LABELS[opts.role];
  const mail = platformEmail({
    title: `Join ${opts.orgName} on Rent Hatch`,
    lines: [
      `${first ? `Hi ${first}, ` : ''}${opts.inviter} invited you to ${opts.orgName} as ${role.label}.`,
      role.description,
      'The link works once and expires in 7 days.',
    ],
    cta: { label: 'Accept invitation', url },
  });
  const r = await sendPlatformEmailOrLink({ to: opts.email, subject: `${opts.inviter} invited you to ${opts.orgName}`, ...mail });
  return { url, delivered: r.delivered };
}
