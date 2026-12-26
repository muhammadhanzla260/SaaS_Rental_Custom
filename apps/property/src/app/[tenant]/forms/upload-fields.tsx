import { FORM_KIND_LABELS, FORM_KINDS, FORM_SOURCE_LABELS, FORM_SOURCES, FORM_STAGE_LABELS, FORM_STAGES, SIGNER_ROLE_LABELS, SIGNER_ROLES } from '@rental/property';
import { FilePick } from '../file-pick';
import { Choose, Text } from '../ui';

/** The upload fields shared by "Add a form" and the TREC cards. */
/** `trecCode`: a TREC form, whose number the broker reads off the PDF so an older version is caught. */
/** `association`: the workspace may add Texas REALTORS forms (Rent Hatch checked it is a member). `versionDate`: ask for it with a catalog form. */
export function FormUploadFields({ catalog, trecCode, association = false, versionDate = false }: { catalog?: boolean; trecCode?: string; association?: boolean; versionDate?: boolean }) {
  return (
    <>
      <FilePick name="file" label="The form, as a PDF" button="Choose the PDF" accept="application/pdf" required
        hint="From zipForm: open the blank form and save or print it as a PDF without your client's details. A PDF without fill-in fields is fine: you draw the boxes next." />
      {versionDate && <Text label="Version date printed on the form" name="effectiveOn" type="date" required={false} hint="For example 01-01-26 at the bottom of each page." />}
      {trecCode && <Text label="Form number printed at the bottom of the PDF" name="formCode" placeholder={trecCode} hint={`TREC's current one is ${trecCode}. An older form is refused.`} />}
      {!catalog && (
        <>
          <Text label="Name" name="name" placeholder="Residential Lease" />
          <Choose label="What it is" name="kind" defaultValue=""><option value="" disabled>Choose one</option>{FORM_KINDS.map((k) => <option key={k} value={k}>{FORM_KIND_LABELS[k]}</option>)}</Choose>
          <Choose label="Where it comes from" name="source" defaultValue=""><option value="" disabled>Choose one</option>{FORM_SOURCES.filter((s) => s !== 'trec' && (association || s !== 'association')).map((s) => <option key={s} value={s}>{FORM_SOURCE_LABELS[s]}</option>)}</Choose>
          <Text label="Form number" name="formCode" required={false} placeholder="TXR-2001" hint="As printed on the form, if it has one." />
          <Text label="Version date" name="effectiveOn" type="date" required={false} />
          <Choose label="Required for" name="requiredFor" defaultValue="">
            <option value="">Not required (send when needed)</option>
            {FORM_STAGES.map((s) => <option key={s} value={s}>{FORM_STAGE_LABELS[s]}</option>)}
          </Choose>
          <fieldset className="flex flex-col gap-1 text-sm">
            <legend className="mb-1 font-semibold">Who signs it</legend>
            {SIGNER_ROLES.map((r) => <label key={r} className="flex items-center gap-2"><input type="checkbox" name={`signer_${r}`} defaultChecked={r !== 'owner'} /> {SIGNER_ROLE_LABELS[r]}</label>)}
          </fieldset>
          <label className="flex items-start gap-2 text-sm" data-testid="form-rights">
            <input type="checkbox" name="rightsConfirmed" required className="mt-1" />
            <span>We may use this form: we wrote it, our attorney did, or it is licensed to us. Members-only forms (such as Texas REALTORS forms) go under their own card, and only for member brokerages.</span>
          </label>
        </>
      )}
    </>
  );
}
