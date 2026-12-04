/**
 * The cars vertical's public contract (commands, queries, events). Other contexts may import only this
 * and ./ui. Filled as each capability lands (reservations in C2).
 */
export { quoteBooking, type BookingQuote, type BookingQuoteInput } from '../domain/booking-quote';
export * from './inputs';
export * from './events';
export * from '../domain/reservation';
export * from '../domain/risk';
