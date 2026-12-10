export const STATUS = { open: ['New', 'warning'], assigned: ['Sent to vendor', 'info'], scheduled: ['Scheduled', 'info'], completed: ['Done', 'success'], cancelled: ['Cancelled', 'neutral'] } as const;
export const PRIORITY = { emergency: ['Emergency', 'danger'], high: ['High', 'warning'], normal: ['Normal', 'neutral'], low: ['Low', 'neutral'] } as const;
export const APPROVAL = { none: null, pending: ['Waiting for approval', 'warning'], approved: ['Approved', 'success'], declined: ['Declined', 'danger'] } as const;
export const BILL_STATUS = { submitted: ['Sent by vendor: check it', 'warning'], open: ['To pay', 'info'], in_batch: ['In a payment batch', 'info'], paid: ['Paid', 'success'], void: ['Void', 'neutral'] } as const;
