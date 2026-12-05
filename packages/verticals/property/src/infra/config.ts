/** Reading and changing property settings. Changes keep their history (draft, then published). */
import { loadSettingLayers, publishSettingDrafts, saveSettingDraft, type Actor, type Db, type Tx } from '@rental/db';
import type { SettingDef } from '@rental/kernel';
import { propertySettings } from '../domain/settings';

/** The value in force now, for the workspace or for one property. */
export async function settingTx<T>(tx: Tx, def: SettingDef<T>, propertyId?: string): Promise<T> {
  const layers = await loadSettingLayers(tx, [def.key], propertyId ? { property: propertyId } : {});
  return propertySettings.resolve(def.key, layers[def.key] ?? []).value as T;
}

/** Change a setting for the whole business, or for one property. `actor.role` is checked. */
export async function setPropertySetting(db: Db, tenantId: string, actor: Actor & { role: string }, key: string, value: unknown, propertyId?: string) {
  const draft = await saveSettingDraft(db, tenantId, actor, propertySettings, {
    key, value, level: propertyId ? 'property' : 'workspace', refId: propertyId,
  });
  await publishSettingDrafts(db, tenantId, actor, [draft.id]);
}
