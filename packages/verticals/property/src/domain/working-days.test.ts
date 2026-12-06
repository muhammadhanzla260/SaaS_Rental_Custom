import { describe, expect, it } from 'vitest';
import { addWorkingDays, bankHolidays, isWorkingDay } from './working-days';

describe('working days for the deposit rule', () => {
  it('knows the 2026 and 2027 bank holidays', () => {
    expect(bankHolidays(2026)).toEqual(['2026-01-01', '2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19', '2026-07-04', '2026-09-07', '2026-10-12', '2026-11-11', '2026-11-26', '2026-12-25']);
    // New Year 2028 is a Saturday: not moved. Juneteenth 2027 is a Saturday too; July 4 2027 is a Sunday: Monday off.
    expect(bankHolidays(2027)).toContain('2027-07-05');
    expect(isWorkingDay('2027-12-31')).toBe(true);
  });

  it('counts two working days after receipt', () => {
    expect(addWorkingDays('2026-12-07', 2)).toBe('2026-12-09'); // Monday → Wednesday
    expect(addWorkingDays('2026-12-04', 2)).toBe('2026-12-08'); // Friday → Tuesday
    expect(addWorkingDays('2026-12-05', 2)).toBe('2026-12-08'); // Saturday → Tuesday
    expect(addWorkingDays('2026-12-23', 2)).toBe('2026-12-28'); // over Christmas
    expect(addWorkingDays('2026-11-25', 2)).toBe('2026-11-30'); // over Thanksgiving
  });
});
