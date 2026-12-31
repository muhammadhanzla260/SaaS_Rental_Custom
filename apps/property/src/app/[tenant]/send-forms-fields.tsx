'use client';

import { useRef, useState } from 'react';
import { FORM_DATA_KEYS, FORM_VALUE_MAX } from '@rental/property';

export type SendForm = { id: string; name: string; suggested: boolean; note: string | null; reviewed: boolean; keys: string[] };

const LABEL = new Map(FORM_DATA_KEYS.map((k) => [k.key, k]));
const GROUPS = [...new Set(FORM_DATA_KEYS.map((k) => k.group))];
const choice = 'flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-subtle p-3 text-sm has-[:checked]:border-accent has-[:checked]:bg-accent/10';
const button = 'inline-flex min-h-11 items-center justify-center rounded-md border border-subtle px-3 text-sm font-semibold hover:bg-surface-2 disabled:opacity-50';

/**
 * Inside the "Send or print" panel: the forms to send, the details they fill in (as on file, and changeable before
 * anything goes out), a look at the filled copy, printing, and how the link goes: by email or on WhatsApp.
 * Works the same on a phone: everything is a full-width tap target.
 */
export function SendFormsFields({ slug, subjectType, subjectId, forms, pdfs, details, whatsappTo, defaultTitle, hiddenNote, agentDefault = true }: {
  slug: string; subjectType: string; subjectId: string; forms: SendForm[]; pdfs: { id: string; title: string }[];
  /** Each detail's value as on file. */
  details: Record<string, string>;
  /** Who WhatsApp opens on: the first signer's name and whether a phone number is on file. */
  whatsappTo: { name: string; phone: boolean };
  defaultTitle: string; hiddenNote: string | null; agentDefault?: boolean;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(forms.filter((f) => f.suggested).map((f) => f.id)));
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [channel, setChannel] = useState<string>('');
  const box = useRef<HTMLDivElement>(null);

  const chosen = forms.filter((f) => picked.has(f.id));
  // The details the chosen forms fill in, in the order of the data list, grouped as it is.
  const used = new Set(chosen.flatMap((f) => f.keys));
  const keys = FORM_DATA_KEYS.filter((k) => used.has(k.key)).map((k) => k.key);
  const changed = keys.filter((k) => k in edits && edits[k] !== (details[k] ?? ''));
  const printable = chosen.filter((f) => f.reviewed);

  /** Open the filled copy in a new tab: posted, so the details typed in never go into an address. */
  const open = (mode: 'preview' | 'print') => {
    const form = document.createElement('form');
    form.method = 'post';
    form.action = `/${slug}/forms/filled`;
    form.target = '_blank';
    const add = (name: string, value: string) => { const i = document.createElement('input'); i.type = 'hidden'; i.name = name; i.value = value; form.appendChild(i); };
    add('mode', mode); add('subjectType', subjectType); add('subjectId', subjectId);
    for (const f of printable) add('template', f.id);
    for (const k of keys) add(`value:${k}`, edits[k] ?? details[k] ?? '');
    document.body.appendChild(form);
    form.submit();
    form.remove();
  };
  const toggle = (id: string, on: boolean) => setPicked((p) => { const n = new Set(p); if (on) n.add(id); else n.delete(id); return n; });

  return (
    <div ref={box} className="flex flex-col gap-4" data-testid="send-fields">
      {forms.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold">Forms</legend>
          {forms.map((f) => (
            <label key={f.id} className={choice}>
              <input type="checkbox" name="template" value={f.id} checked={picked.has(f.id)} onChange={(e) => toggle(f.id, e.target.checked)} className="mt-0.5 size-5 shrink-0" />
              <span>{f.name}{f.note && <span className="ml-1 text-xs text-fg-3">({f.note})</span>}{!f.reviewed && <span className="ml-1 text-xs text-warning">(check its matches under Forms first)</span>}</span>
            </label>
          ))}
        </fieldset>
      )}
      {pdfs.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold">Documents uploaded here (sent as they are)</legend>
          {pdfs.map((d) => <label key={d.id} className={choice}><input type="checkbox" name="document" value={d.id} className="mt-0.5 size-5 shrink-0" /> {d.title}</label>)}
        </fieldset>
      )}
      {hiddenNote && <p className="text-xs text-fg-3">{hiddenNote}</p>}

      {chosen.length > 0 && (
        <details open className="rounded-lg border border-subtle" data-testid="form-details">
          <summary className="flex min-h-11 cursor-pointer items-center px-3 text-sm font-semibold">
            Check the details{keys.length ? ` (${keys.length})` : ''}{changed.length ? <span className="ml-2 rounded bg-warning/20 px-1.5 text-xs font-semibold">{changed.length} changed</span> : null}
          </summary>
          <div className="flex flex-col gap-3 border-t border-subtle p-3">
            <p className="text-xs text-fg-3">What the forms fill in, from what is on file. Change anything that is wrong for these papers only; the record itself stays as it is. Signatures, dates of signing and ticks are not typed here.</p>
            {keys.length === 0 && <p className="text-sm text-fg-3">These forms fill in no details: they are sent as they are.</p>}
            {GROUPS.map((g) => {
              const inGroup = keys.filter((k) => LABEL.get(k)?.group === g);
              if (!inGroup.length) return null;
              return (
                <fieldset key={g} className="flex flex-col gap-2">
                  <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-3">{g}</legend>
                  {inGroup.map((k) => {
                    const value = edits[k] ?? details[k] ?? '';
                    const isChanged = changed.includes(k);
                    return (
                      <label key={k} className="flex flex-col gap-1 text-sm">
                        <span className="flex items-center gap-2">{LABEL.get(k)?.label ?? k}{isChanged && <span className="text-xs font-semibold text-warning">changed</span>}{!value && <span className="text-xs text-fg-3">empty</span>}</span>
                        <span className="flex gap-2">
                          <input name={`value:${k}`} value={value} maxLength={FORM_VALUE_MAX} onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))}
                            className={`min-h-11 w-full rounded-md border bg-surface px-2 ${isChanged ? 'border-warning' : 'border-subtle'}`} data-testid="form-detail" data-key={k} />
                          {isChanged && <button type="button" className={button} onClick={() => setEdits((x) => { const n = { ...x }; delete n[k]; return n; })} aria-label={`Put back what is on file for ${LABEL.get(k)?.label ?? k}`}>Undo</button>}
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              );
            })}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button} disabled={!printable.length} onClick={() => open('preview')} data-testid="preview-filled">See the filled copy</button>
              <button type="button" className={button} disabled={!printable.length} onClick={() => open('print')} data-testid="print-filled">Print to sign on paper</button>
            </div>
            {printable.length < chosen.length && <p className="text-xs text-warning">Forms whose matches are not checked yet are left out of the copy.</p>}
          </div>
        </details>
      )}

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-semibold">Title</span>
        <input name="title" placeholder={defaultTitle} maxLength={200} className="min-h-11 w-full rounded-md border border-subtle bg-surface px-2" />
      </label>
      <label className={choice}><input type="checkbox" name="agentSigns" defaultChecked={agentDefault} className="mt-0.5 size-5 shrink-0" /> I sign for the brokerage after them</label>

      <fieldset className="flex flex-col gap-2" data-testid="send-channel">
        <legend className="mb-1 text-sm font-semibold">How {whatsappTo.name} gets the link</legend>
        <label className={choice}>
          <input type="radio" name="channel" value="email" checked={channel === 'email'} onChange={() => setChannel('email')} className="mt-0.5 size-5 shrink-0" />
          <span><span className="block font-semibold">Email</span><span className="text-fg-2">Rent Hatch emails them their private link now.</span></span>
        </label>
        <label className={choice}>
          <input type="radio" name="channel" value="whatsapp" checked={channel === 'whatsapp'} onChange={() => setChannel('whatsapp')} className="mt-0.5 size-5 shrink-0" />
          <span><span className="block font-semibold">WhatsApp</span><span className="text-fg-2">You send the link from your own WhatsApp: after this, press &ldquo;Send on WhatsApp&rdquo;{whatsappTo.phone ? ` and it opens on ${whatsappTo.name}'s number with the message written` : `; there is no phone number on file, so you choose ${whatsappTo.name} in WhatsApp`}. The code to confirm it is them still goes by email.</span></span>
        </label>
      </fieldset>
    </div>
  );
}
