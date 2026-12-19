/**
 * Property management messages: what each one is, the fields its wording can use and the starting wording.
 * Moved from the events message list (the property work kept them there while it ran inside events).
 * Queued with enqueueMessage (@rental/platform); the property worker sends them (apps/property-worker).
 */
export type PropertyChannel = 'email' | 'sms';
export type PropertyMessageGroup = 'instant' | 'scheduled' | 'internal';

export const PROPERTY_MESSAGES = {
  prop_rent_due: { label: 'Rent reminder', group: 'instant', channels: ['email', 'sms'], when: 'Before rent is due, if it is not paid yet: the amount and the due date.' },
  prop_rent_late: { label: 'Rent is late', group: 'instant', channels: ['email', 'sms'], when: 'When the grace days have passed and rent is still unpaid.' },
  prop_payment_received: { label: 'Payment received', group: 'instant', channels: ['email'], when: 'To the tenant, each time a payment is recorded: amount, method and what is still owed.' },
  prop_payment_returned: { label: 'Payment returned', group: 'instant', channels: ['email', 'sms'], when: 'To the tenant when a payment bounces, with what is now owed.' },
  prop_payout_sent: { label: 'Owner payment sent', group: 'instant', channels: ['email'], when: 'To the owner when their payment is marked sent.' },
  prop_statement_ready: { label: 'Owner statement ready', group: 'instant', channels: ['email'], when: 'To the owner when the monthly statement is issued.' },
  prop_renewal_offer: { label: 'Renewal offer', group: 'instant', channels: ['email'], when: 'To the tenant when a renewal is offered: new rent, term and the date the offer ends.' },
  prop_approval_needed: { label: 'Needs your approval (staff)', group: 'internal', channels: ['email'], when: 'To approvers when something waits for a second person: a payout, a month end, a deposit refund, a bank account.' },
  prop_job_assigned: { label: 'New job (to the vendor)', group: 'instant', channels: ['email', 'sms'], when: 'To the vendor when a work order is sent to them, with the job link.' },
  prop_repair_approval: { label: 'Repair needs the owner\'s approval', group: 'instant', channels: ['email'], when: 'To the owner when a repair costs more than their approval limit.' },
  prop_repair_update: { label: 'Repair update (to the tenant)', group: 'instant', channels: ['email', 'sms'], when: 'To the tenant when we receive their request, when it is scheduled, and when it is done or closed.' },
  prop_repair_owner: { label: 'Repair update (to the owner)', group: 'instant', channels: ['email'], when: 'To the owner when a repair goes ahead without needing their approval, when it is scheduled, and when it is done (with the photos).' },
  prop_job_go_ahead: { label: 'Go ahead with the job (to the vendor)', group: 'instant', channels: ['email', 'sms'], when: 'To the vendor who sent a price first, when the cost is agreed and the work can start.' },
  prop_owner_contribution: { label: 'Owner asked to add money', group: 'instant', channels: ['email'], when: 'To the owner when you ask for money: the repair reserve, or a repair that costs more than is held for them.' },
  prop_owner_paid: { label: 'Payment received (to the owner)', group: 'instant', channels: ['email'], when: 'To the owner when money they were asked for is paid online.' },
  prop_application_unfinished: { label: 'Application: one step left (to the applicant)', group: 'instant', channels: ['email'], when: 'To the applicant when they fill in an application and the fee is paid online: their private link, to pay and finish it.' },
  prop_application_received: { label: 'Application received (to the applicant)', group: 'instant', channels: ['email'], when: 'To the applicant when their rental application arrives, with a link to check its status.' },
  prop_payout_returned: { label: 'Owner payout came back', group: 'instant', channels: ['email'], when: 'To the owner, when a payout already sent is recorded as returned by the bank or the post.' },
  prop_refund_sent: { label: 'Refund sent', group: 'instant', channels: ['email'], when: 'To whoever paid, when all or part of an online payment is sent back to their card or bank.' },
  prop_autopay_failed: { label: 'Autopay did not work (to the tenant)', group: 'instant', channels: ['email'], when: 'To the tenant when their automatic payment could not be started, so they can pay another way in time.' },
  prop_application_fee_paid: { label: 'Application fee received (to the applicant)', group: 'instant', channels: ['email'], when: 'To the applicant when their application fee, paid online, has arrived.' },
  prop_application_decision: { label: 'Application decision (to the applicant)', group: 'instant', channels: ['email'], when: 'To the applicant when their application is approved or declined. A decline based on a screening report includes the adverse action notice.' },
  prop_sign_request: { label: 'Lease to sign (to the tenant)', group: 'instant', channels: ['email'], when: 'To the tenant when a lease is sent for signature, with the signing link.' },
  prop_owner_agreement: { label: 'Proposal and agreement to sign (to the owner)', group: 'instant', channels: ['email'], when: 'To a new owner when you send the proposal: a private link to read it and sign, or say no.' },
  prop_owner_agreement_reminder: { label: 'Reminder to sign the agreement (to the owner)', group: 'scheduled', channels: ['email'], when: 'To the owner 3 and 10 days after the proposal was sent, if they have not answered.' },
  prop_owner_welcome: { label: 'Welcome and login (to the owner)', group: 'instant', channels: ['email'], when: 'To the owner as soon as they sign: the next steps and the link to open their owner account.' },
  prop_deadline: { label: 'Deadline coming up (staff)', group: 'internal', channels: ['email'], when: 'To approvers before a deadline: deposit refunds due, leases ending with no offer.' },
} as const satisfies Record<string, { label: string; group: PropertyMessageGroup; channels: readonly PropertyChannel[]; when: string }>;

export type PropertyMessageType = keyof typeof PROPERTY_MESSAGES;
export const PROPERTY_MESSAGE_TYPES = Object.keys(PROPERTY_MESSAGES) as [PropertyMessageType, ...PropertyMessageType[]];

/** The fields a property message can use, with a sample for the preview. */
export const PROPERTY_TEMPLATE_FIELDS = [
  { key: 'customer.first_name', label: 'Customer first name', sample: 'Maria' },
  { key: 'customer.name', label: 'Customer name', sample: 'Maria Gonzalez' },
  { key: 'payment.amount', label: 'Payment amount', sample: '$185.43' },
  { key: 'org.name', label: 'Business name', sample: 'Freedom Fun USA' },
  { key: 'org.phone', label: 'Business phone', sample: '(512) 981-5557' },
  { key: 'reason', label: 'Reason', sample: 'Card declined' },
  { key: 'payment.detail', label: 'How it was paid', sample: 'Card ending in 4242 · Oct 2, 2026' },
  { key: 'late_fee.text', label: 'Late-fee wording from Settings', sample: 'Under your lease, a late fee of $50.00 is charged when rent is still unpaid 3 days after it is due.' },
  { key: 'payment.next', label: 'What changes after a bounce (fee, autopay, certified funds)', sample: 'A returned-payment fee of $30.00 was added. Autopay is paused until your manager turns it back on.' },
  { key: 'org.email', label: 'Business email', sample: 'care@freedomfunusa.com' },
  { key: 'property.name', label: 'Property', sample: 'Elm House, 12 Elm St' },
  { key: 'lease.number', label: 'Lease number', sample: 'L-00012' },
  { key: 'rent.amount', label: 'Rent amount', sample: '$1,800.00' },
  { key: 'rent.due_date', label: 'Rent due date', sample: 'Jan 1, 2027' },
  { key: 'balance.due', label: 'What the tenant owes now', sample: '$1,800.00' },
  { key: 'payout.amount', label: 'Amount paid to the owner', sample: '$1,156.00' },
  { key: 'statement.period', label: 'Statement month', sample: 'December 2026' },
  { key: 'renewal.rent', label: 'Renewal rent', sample: '$1,900.00' },
  { key: 'renewal.term', label: 'Renewal term', sample: 'Feb 1, 2027 to Jan 31, 2028' },
  { key: 'renewal.expires', label: 'Renewal offer open until', sample: 'Jan 4, 2027' },
  { key: 'portal_link', label: 'Link to their portal', sample: 'https://property.renthatch.org/tenant/mg-property' },
  { key: 'fee.text', label: 'The application fee and how to pay it', sample: 'The application fee is $60.00. We will tell you how to pay it.' },
  { key: 'job.number', label: 'Work order number', sample: 'WO-00012' },
  { key: 'job.title', label: 'What the job is', sample: 'Kitchen sink leaking' },
  { key: 'job.address', label: 'Job address', sample: '12 Elm St, San Antonio' },
  { key: 'job.when', label: 'Job date', sample: 'Jan 6, 2027' },
  { key: 'job.status', label: 'Job news', sample: 'is scheduled for Jan 6, 2027' },
  { key: 'job.note', label: 'What to do first (vendor)', sample: 'Please send us your price first. Do not start until we tell you to go ahead.' },
  { key: 'job.steps', label: 'What to do on the job page (vendor)', sample: 'Open the job to see the details and photos and send your price' },
  { key: 'job_link', label: 'Link to the job (vendor)', sample: 'https://property.renthatch.org/job/…' },
  { key: 'repair.amount', label: 'Repair cost', sample: '$450.00' },
  { key: 'contribution.amount', label: 'Amount the owner is asked to add', sample: '$250.00' },
  { key: 'pay_link', label: 'Link to pay, no login needed (owner)', sample: 'https://property.renthatch.org/pay/…' },
  { key: 'refund.text', label: 'The refund promise for the repair reserve', sample: 'Fully refundable if your home is not rented. Only repairs already paid from it are taken off.' },
  { key: 'application.number', label: 'Application number', sample: 'APP-00012' },
  { key: 'listing.headline', label: 'Listing headline', sample: '3-bed house near the Pearl' },
  { key: 'status_link', label: 'Link to check the application', sample: 'https://property.renthatch.org/apply/status/…' },
  { key: 'decision.text', label: 'The decision and what it means', sample: 'Your application has been approved. We will send the lease to sign shortly.' },
  { key: 'sign_link', label: 'Link to sign the lease', sample: 'https://property.renthatch.org/sign/…' },
  { key: 'sign.days', label: 'Days the signing link works', sample: '14' },
  { key: 'agreement_link', label: 'Link to read and sign the management agreement', sample: 'https://property.renthatch.org/proposal/…' },
  { key: 'iabs.text', label: 'The brokerage services notice and its link', sample: 'Texas law asks us to give you this notice: https://…' },
  { key: 'invite_link', label: 'Link to open the owner account', sample: 'https://property.renthatch.org/owner-invite/…' },
  { key: 'alert.what', label: 'What needs attention (staff)', sample: 'An owner payout of $1,156.00 for 1 owner' },
  { key: 'alert.link', label: 'Where to act (staff)', sample: 'https://property.renthatch.org/mg-property/payouts' },
] as const;

/** The fields a property management message can use (shared fields such as org.name included). */
export const PROPERTY_TEMPLATE_FIELD_KEYS: readonly string[] = [
  'customer.first_name', 'customer.name', 'property.name', 'lease.number', 'rent.amount', 'rent.due_date', 'balance.due', 'payment.amount', 'payment.detail', 'payment.next', 'late_fee.text',
  'payout.amount', 'statement.period', 'job.number', 'job.title', 'job.address', 'job.when', 'job.status', 'job.note', 'job.steps', 'job_link', 'repair.amount', 'contribution.amount', 'pay_link', 'refund.text', 'application.number', 'listing.headline', 'status_link', 'decision.text', 'sign_link', 'sign.days', 'agreement_link', 'iabs.text', 'invite_link', 'renewal.rent', 'renewal.term', 'renewal.expires', 'portal_link', 'alert.what', 'alert.link', 'reason', 'org.name', 'org.phone', 'org.email',
];

type Default = { subject: string; body: string; buttonText: string; button: null };
const sms = (body: string): Default => ({ subject: '', body, buttonText: '', button: null });

/** Starting wording for every property message. */
export const PROPERTY_DEFAULT_TEMPLATES: Record<PropertyMessageType, Partial<Record<PropertyChannel, Default>>> = {
  prop_rent_due: {
    sms: sms('{org.name}: rent of {rent.amount} for {property.name} is due {rent.due_date}. Balance: {balance.due}.'),
    email: { subject: 'Rent of {rent.amount} is due {rent.due_date}', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nA friendly reminder that rent of {rent.amount} for {property.name} is due on {rent.due_date}. Your balance today is {balance.due}.\n\nSee your payments and balance at any time: {portal_link}\n\nAlready paid? Thank you, you can ignore this email.' } },
  prop_rent_late: {
    sms: sms('{org.name}: rent for {property.name} due {rent.due_date} is unpaid. Balance {balance.due}. Please pay or call {org.phone}.'),
    email: { subject: 'Rent for {property.name} is past due', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nWe have not received the rent of {rent.amount} that was due on {rent.due_date} for {property.name}. Your balance is now {balance.due}.\n\n{late_fee.text}\n\nPlease pay as soon as you can. If something has come up, reply to this email or call {org.phone} and we will talk it through.' } },
  prop_payment_received: { email: { subject: 'Payment of {payment.amount} received', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you. We received {payment.amount} ({payment.detail}) for {property.name}.\n\nYour balance is now {balance.due}. Checks and bank payments count as paid once they clear.\n\nYour tenant portal: {portal_link}' } },
  prop_payment_returned: {
    sms: sms('{org.name}: your payment of {payment.amount} for {property.name} was returned by the bank. Balance {balance.due}. Please call {org.phone}.'),
    email: { subject: 'Your payment of {payment.amount} was returned', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nYour bank returned the payment of {payment.amount} for {property.name} ({reason}). Your balance is now {balance.due}.\n\n{payment.next}\n\nPlease pay again, or reply to this email or call {org.phone} if you think this is a mistake.' } },
  prop_payout_sent: { email: { subject: 'We sent you {payout.amount}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nWe have sent your owner payment of {payout.amount} for {property.name}. Bank transfers usually arrive in 1 to 3 business days.\n\nSee every payment and statement in your owner portal: {portal_link}' } },
  prop_statement_ready: { email: { subject: 'Your owner statement for {statement.period}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nYour statement for {statement.period} is ready: rent received, our fees, payments to you and the balance we hold.\n\nOpen it in your owner portal: {portal_link}' } },
  prop_renewal_offer: { email: { subject: 'Renewal offer for {property.name}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nWe would love you to stay at {property.name}. We are offering a renewal at {renewal.rent} a month, {renewal.term}.\n\nAccept it or say no in your tenant portal: {portal_link}\n\nThis offer is open until {renewal.expires}. Questions? Reply to this email or call {org.phone}.' } },
  prop_job_assigned: {
    sms: sms('{org.name}: new job {job.number} at {job.address}: {job.title}. Details: {job_link}'),
    email: { subject: 'New job {job.number}: {job.title}', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nWe have a job for you at {job.address}: {job.title}.\n\n{job.note}\n\n{job.steps}: {job_link}\n\nQuestions? Call {org.phone}.' } },
  prop_repair_approval: { email: { subject: 'Please approve a repair at {property.name}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nA repair at {property.name} needs your approval: {job.title}, about {repair.amount}.\n\nApprove or decline it in your owner portal: {portal_link}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_repair_owner: { email: { subject: 'Repair at {property.name}: {job.title}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThe repair "{job.title}" ({job.number}) at {property.name} {job.status}.\n\nSee the photos and follow every step in your owner portal: {portal_link}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_job_go_ahead: {
    sms: sms('{org.name}: please go ahead with job {job.number} at {job.address}: {job.title}. {job_link}'),
    email: { subject: 'Go ahead with job {job.number}: {job.title}', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nThe cost is agreed, so please go ahead with {job.title} at {job.address}.\n\nSet your date on the job page. When you finish, add a photo of the finished work there: {job_link}\n\nQuestions? Call {org.phone}.' } },
  prop_repair_update: {
    sms: sms('{org.name}: your repair ({job.title}) {job.status}.'),
    email: { subject: 'Your repair {job.status}', button: null, buttonText: '',
      body: 'Hi {customer.first_name},\n\nYour repair request "{job.title}" at {property.name} {job.status}.\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_owner_contribution: { email: { subject: 'Please pay {contribution.amount} for {property.name}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nPlease pay {contribution.amount} for {property.name}.\n\nWhat it is for: {reason}.\n\n{refund.text}\n\nPay here. You do not need to sign in: {pay_link}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_owner_paid: { email: { subject: 'We received your {payment.amount}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you. We received {payment.amount} for {property.name} ({reason}). A bank payment counts as final once your bank confirms it.\n\n{refund.text}\n\nYou can see it in your owner account: {portal_link}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_approval_needed: { email: { subject: 'Waiting for your approval: {alert.what}', button: null, buttonText: '',
    body: '{alert.what} is waiting for a second person to approve it.\n\nReview it here: {alert.link}' } },
  prop_application_unfinished: { email: { subject: 'One step left: pay {payment.amount} to finish application {application.number}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nYour answers for {listing.headline} are saved. We start reviewing your application as soon as the {payment.amount} application fee is paid.\n\nPay it and follow your application here: {status_link}\n\nAlready paid? Then you are done. Keep this link: it shows where your application stands.\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_application_received: { email: { subject: 'We received your application {application.number}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you for applying for {listing.headline}. Your application number is {application.number}.\n\nCheck where it stands at any time: {status_link}\n\n{fee.text}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_payout_returned: { email: { subject: 'Your payout of {payout.amount} came back to us', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThe payout of {payout.amount} for {property.name} could not be delivered and came back to us. Your money is safe in the trust account and we will send it again.\n\nPlease call us at {org.phone} to check your payment details. For your safety, never send bank details by email.' } },
  prop_refund_sent: { email: { subject: 'We sent back {payment.amount}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nWe sent {payment.amount} back to the card or bank account you paid with ({reason}). Banks usually show it within 5 to 10 business days.\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_autopay_failed: { email: { subject: 'Your automatic payment did not work', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nWe could not take your automatic payment of {payment.amount} for {property.name}. Nothing was charged, and autopay is paused.\n\nYour balance is {balance.due}. Please pay it here so it is not late: {portal_link}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_application_fee_paid: { email: { subject: 'We received your application fee', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you. We received your {payment.amount} application fee for {listing.headline} (application {application.number}).\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_application_decision: { email: { subject: 'Your application {application.number}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\n{decision.text}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_sign_request: { email: { subject: 'Your lease for {property.name} is ready to sign', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nYour lease for {property.name} is ready. Read it and sign here: {sign_link}\n\nThe link works for {sign.days} days. Questions? Reply to this email or call {org.phone}.' } },
  prop_owner_agreement: { email: { subject: 'Your management proposal for {property.name}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you for talking with us about {property.name}. Our proposal and management agreement are ready: the rent we recommend, our fees and the terms.\n\nRead it and sign, or tell us it is not for you: {agreement_link}\n\n{iabs.text}\n\nThe link works for {sign.days} days. Questions? Reply to this email or call {org.phone}.' } },
  prop_owner_agreement_reminder: { email: { subject: 'A reminder about your proposal for {property.name}', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nYour management proposal for {property.name} is still waiting for your answer.\n\nRead it and sign, or tell us it is not for you: {agreement_link}\n\nQuestions? Reply to this email or call {org.phone}.' } },
  prop_owner_welcome: { email: { subject: 'Welcome to {org.name}: open your account', button: null, buttonText: '',
    body: 'Hi {customer.first_name},\n\nThank you for signing. We will now get {property.name} ready to rent.\n\nOpen your owner account and choose a password, to see your home, your signed agreement, payments and statements: {invite_link}\n\nThe link works once and expires in 7 days. Questions? Reply to this email or call {org.phone}.' } },
  prop_deadline: { email: { subject: 'Coming up: {alert.what}', button: null, buttonText: '',
    body: '{alert.what}\n\nSee it here: {alert.link}' } },
};
