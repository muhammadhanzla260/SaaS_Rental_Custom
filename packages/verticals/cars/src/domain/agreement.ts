/**
 * The car rental agreement, pure. Filled from the booking and the terms locked at confirm, so what the
 * customer signs says exactly what they will be charged under. Headings in English and Arabic; the body
 * is English (an Arabic body is a translation the business must supply; a placeholder is never invented).
 * The rendered text is hashed; a signature binds to that hash and to the terms fingerprint.
 */
import { canonicalJson, format, money, percentLabel, sha256Hex } from '@rental/kernel';

export type AgreementInput = {
  business: { name: string; legalName?: string | null; taxId?: string | null; address?: string | null; phone?: string | null };
  bookingNumber: string;
  renter: { name: string; phone?: string | null; email?: string | null };
  drivers: { name: string; role: 'primary' | 'additional'; licenceCountry: string }[];
  car: { className: string; example?: string | null; plate?: string | null };
  pickup: { at: string; branch: string };
  return: { at: string; branch: string };
  currency: string;
  locale: string;
  total: number;
  lines: { label: string; amount: number }[];
  terms: {
    deposit: number; depositReleaseDays: number; kmPerDay: number | null; kmPerMonth: number | null; excessPerKm: number;
    graceMinutes: number; lateHoursMax: number; tollAdminFee: number; fineAdminFee: number; pricesIncludeVat: boolean; vatBp: number;
  };
  termsHash: string | null;
};

export type AgreementSection = { heading: string; headingAr: string; body: string[] };
export type RenderedAgreement = { title: string; titleAr: string; sections: AgreementSection[]; text: string; hash: string };

export function renderCarAgreement(a: AgreementInput): RenderedAgreement {
  const fm = (n: number) => format(money(n, a.currency), a.locale);
  const t = a.terms;
  const mileage = t.kmPerDay == null && t.kmPerMonth == null
    ? 'Unlimited kilometres are included.'
    : `${t.kmPerDay != null ? `${t.kmPerDay} km a day` : ''}${t.kmPerDay != null && t.kmPerMonth != null ? ' (or ' : ''}${t.kmPerMonth != null ? `${t.kmPerMonth} km a month` : ''}${t.kmPerDay != null && t.kmPerMonth != null ? ')' : ''} are included; each extra kilometre costs ${fm(t.excessPerKm)}.`;
  const sections: AgreementSection[] = [
    {
      heading: 'Parties', headingAr: 'الأطراف',
      body: [
        `Owner: ${a.business.legalName || a.business.name}${a.business.taxId ? `, TRN ${a.business.taxId}` : ''}${a.business.address ? `, ${a.business.address}` : ''}.`,
        `Renter: ${a.renter.name}${a.renter.phone ? `, ${a.renter.phone}` : ''}${a.renter.email ? `, ${a.renter.email}` : ''}.`,
        `Authorised drivers: ${a.drivers.map((d) => `${d.name} (${d.role === 'primary' ? 'main driver' : 'additional driver'}, licence ${d.licenceCountry})`).join('; ')}. Nobody else may drive the car.`,
      ],
    },
    {
      heading: 'Vehicle and rental period', headingAr: 'المركبة ومدة الإيجار',
      body: [
        // The plate is not in the text: it goes on the hand-over sheet, so assigning a car does not need a new signature.
        `Booking ${a.bookingNumber}: ${a.car.className}${a.car.example ? ` (${a.car.example})` : ''}; the car assigned at hand-over, recorded on the hand-over sheet.`,
        `Pick-up: ${a.pickup.at} at ${a.pickup.branch}. Return: ${a.return.at} at ${a.return.branch}.`,
      ],
    },
    {
      heading: 'Charges', headingAr: 'الرسوم',
      body: [
        ...a.lines.map((l) => `${l.label}: ${fm(l.amount)}`),
        `Total: ${fm(a.total)} (${t.vatBp ? `VAT ${percentLabel(t.vatBp)} ${t.pricesIncludeVat ? 'included' : 'added'}` : 'no VAT'}).`,
        mileage,
      ],
    },
    {
      heading: 'Security deposit', headingAr: 'مبلغ التأمين',
      body: [
        t.deposit > 0
          ? `A deposit of ${fm(t.deposit)} is secured at pick-up and released ${t.depositReleaseDays} days after return, less any damage, fuel, traffic fines, tolls and fees owed under this agreement.`
          : 'No security deposit is taken for this rental.',
      ],
    },
    {
      heading: 'Return, late return and fuel', headingAr: 'الإرجاع والتأخير والوقود',
      body: [
        `The car is returned on time, clean and with the same fuel level. Up to ${t.graceMinutes} minutes late is free; after that each late hour is charged, and more than ${t.lateHoursMax} hours late is charged as an extra day.`,
        'Missing fuel is charged at the pump price plus a refuelling service.',
      ],
    },
    {
      heading: 'Traffic fines, tolls and the law', headingAr: 'المخالفات المرورية والرسوم والقانون',
      body: [
        `Traffic fines and toll charges (such as Salik) during the rental are the renter's and are charged with an admin fee of ${fm(t.fineAdminFee)} per fine and ${fm(t.tollAdminFee)} per toll.`,
        'The renter follows the traffic law, does not drive under the influence, does not take the car across a border without written permission, and reports any accident to the police at once (a police report is needed for insurance).',
      ],
    },
    {
      heading: 'Damage and insurance', headingAr: 'الأضرار والتأمين',
      body: [
        'The car is insured as required by law. The renter pays the insurance excess for damage they cause, unless a protection plan on this booking reduces it, and pays in full for damage not covered by insurance (for example driving without a police report, by an unauthorised driver, or in breach of this agreement).',
        'The condition at pick-up and return is recorded with photos; the renter may add remarks before driving away.',
      ],
    },
    {
      heading: 'Personal data', headingAr: 'البيانات الشخصية',
      body: ['Identity documents and licences are kept to meet rental and traffic law and are deleted when no longer needed. Only authorised staff see them, and every view is recorded.'],
    },
  ];
  const text = [
    `CAR RENTAL AGREEMENT / عقد تأجير سيارة — ${a.bookingNumber}`,
    ...sections.flatMap((s) => [``, `${s.heading} / ${s.headingAr}`, ...s.body]),
    ``,
    a.termsHash ? `Terms fingerprint: ${a.termsHash}` : '',
  ].join('\n');
  return { title: 'Car rental agreement', titleAr: 'عقد تأجير سيارة', sections, text, hash: sha256Hex(canonicalJson({ text })) };
}
