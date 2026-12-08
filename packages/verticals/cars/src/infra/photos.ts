/**
 * Car photos: up to 8 per car, the first is the cover. A model photo (vehicle_models.photo_file_id) stands in
 * for every car of that model without its own. Files are checked by their bytes (not the browser's type) and
 * stored public, so booking pages and emails can show them; car photos carry no personal data.
 */
import { eq } from 'drizzle-orm';
import { storeFile, withTenant, type Db, type UploadedFile } from '@rental/db';
import { audit, OrgError, type Actor } from '@rental/platform';
import { safeFileName, sniffMime } from './kyc';
import { vehicleModels, vehicles } from './schema';

const CARS = { verticals: 'cars' as const };
const PHOTO_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/heic'];
const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_CAR_PHOTOS = 8;

function checkPhoto(f: UploadedFile): UploadedFile {
  if (f.bytes.length > MAX_BYTES) throw new OrgError('Each photo must be 10 MB or smaller.', 'invalid');
  const real = sniffMime(f.bytes);
  if (!real || !PHOTO_MIME.includes(real)) throw new OrgError('Photos must be JPG, PNG, WebP or HEIC.', 'invalid');
  return { ...f, mime: real, filename: safeFileName(f.filename, real) };
}

async function lockCar(tx: Parameters<Parameters<typeof withTenant>[2]>[0], vehicleId: string) {
  const [v] = await tx.select({ id: vehicles.id, photos: vehicles.photos, modelId: vehicles.modelId }).from(vehicles).where(eq(vehicles.id, vehicleId)).for('update').limit(1);
  if (!v) throw new OrgError('Car not found.', 'not_found');
  return v;
}

/** Add photos to a car (the first ever becomes the cover). */
export async function addVehiclePhotos(db: Db, tenantId: string, actor: Actor, vehicleId: string, files: UploadedFile[]) {
  if (!files.length) throw new OrgError('Choose at least one photo.', 'invalid');
  const checked = files.map(checkPhoto);
  return withTenant(db, tenantId, async (tx) => {
    const v = await lockCar(tx, vehicleId);
    if (v.photos.length + checked.length > MAX_CAR_PHOTOS) throw new OrgError(`A car can have up to ${MAX_CAR_PHOTOS} photos; it has ${v.photos.length}.`, 'invalid');
    const ids: string[] = [];
    for (const f of checked) ids.push(await storeFile(tx, tenantId, actor.userId ?? null, f, 'vehicle_photo', true));
    const photos = [...v.photos, ...ids];
    await tx.update(vehicles).set({ photos }).where(eq(vehicles.id, vehicleId));
    await audit(tx, tenantId, actor, { type: 'cars.vehicle', id: vehicleId }, 'cars.vehicle_photos_added', { count: ids.length });
    return photos;
  }, CARS);
}

export async function removeVehiclePhoto(db: Db, tenantId: string, actor: Actor, vehicleId: string, fileId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const v = await lockCar(tx, vehicleId);
    const photos = v.photos.filter((p) => p !== fileId);
    await tx.update(vehicles).set({ photos }).where(eq(vehicles.id, vehicleId));
    await audit(tx, tenantId, actor, { type: 'cars.vehicle', id: vehicleId }, 'cars.vehicle_photo_removed', { fileId });
    return photos;
  }, CARS);
}

/** Make one photo the cover (shown in lists and on booking pages). */
export async function coverVehiclePhoto(db: Db, tenantId: string, actor: Actor, vehicleId: string, fileId: string) {
  return withTenant(db, tenantId, async (tx) => {
    const v = await lockCar(tx, vehicleId);
    if (!v.photos.includes(fileId)) throw new OrgError('That photo is not on this car.', 'not_found');
    const photos = [fileId, ...v.photos.filter((p) => p !== fileId)];
    await tx.update(vehicles).set({ photos }).where(eq(vehicles.id, vehicleId));
    await audit(tx, tenantId, actor, { type: 'cars.vehicle', id: vehicleId }, 'cars.vehicle_photo_cover', { fileId });
    return photos;
  }, CARS);
}

/** Use one of a car's photos for its model: every car of that model without its own photo shows it. */
export async function useAsModelPhoto(db: Db, tenantId: string, actor: Actor, vehicleId: string, fileId: string | null) {
  return withTenant(db, tenantId, async (tx) => {
    const v = await lockCar(tx, vehicleId);
    if (fileId && !v.photos.includes(fileId)) throw new OrgError('That photo is not on this car.', 'not_found');
    await tx.update(vehicleModels).set({ photoFileId: fileId } as never).where(eq(vehicleModels.id, v.modelId));
    await audit(tx, tenantId, actor, { type: 'cars.vehicle_model', id: v.modelId }, 'cars.model_photo_set', { fileId });
  }, CARS);
}
