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

/** Owner invitation for a workspace the platform owner created in the console. */
export async function sendOwnerWorkspaceEmail(opts: { email: string; name?: string | null; token: string; orgName: string }) {
  const url = appUrl(`/invite/${opts.token}`);
  const first = opts.name?.split(' ')[0];
  const mail = platformEmail({
    title: `Your workspace for ${opts.orgName} is ready`,
    lines: [
      `${first ? `Hi ${first}, ` : ''}a Rent Hatch property management workspace has been created for ${opts.orgName}, with you as the owner.`,
      'Choose a password (or sign in if you already have a login) and you will land in it.',
      'The link works once and expires in 7 days.',
    ],
    cta: { label: 'Open my workspace', url },
  });
  const r = await sendPlatformEmailOrLink({ to: opts.email, subject: `Your ${opts.orgName} workspace on Rent Hatch`, ...mail });
  return { url, delivered: r.delivered };
}
