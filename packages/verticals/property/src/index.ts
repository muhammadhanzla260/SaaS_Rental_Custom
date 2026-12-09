/**
 * The property product (docs/three-apps/plan.md S2-03): portfolio, agreements, leasing, leases,
 * receivables, trust, maintenance, compliance and reporting (docs/property/architecture.md §4).
 * It imports the kernel, platform contracts and platform-db only, never another vertical.
 */
export { propertyMigrations, PROPERTY_SCHEMAS } from './migrations';
export * from './permissions';
