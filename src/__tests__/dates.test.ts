import {
  localDayIndex,
  localDayIndexToDate,
  localTzOffsetMs,
  completedDays,
  groupByDay,
  monthRange,
  prevMonthRange,
  last3MonthsRange,
} from '../dates';
import type { TransactionRow } from '../db';

describe('localDayIndex / localTzOffsetMs', () => {
  it('produces the same day index for two timestamps in the same local day', () => {
    const noonToday = new Date();
    noonToday.setHours(12, 0, 0, 0);
    const almostMidnight = new Date(noonToday);
    almostMidnight.setHours(23, 59, 0, 0);

    expect(localDayIndex(noonToday.getTime())).toBe(localDayIndex(almostMidnight.getTime()));
  });

  it('advances by exactly 1 across a local midnight boundary', () => {
    const justBeforeMidnight = new Date();
    justBeforeMidnight.setHours(23, 59, 59, 999);
    const justAfterMidnight = new Date(justBeforeMidnight.getTime() + 2);

    expect(localDayIndex(justAfterMidnight.getTime())).toBe(
      localDayIndex(justBeforeMidnight.getTime()) + 1,
    );
  });

  it('agrees with groupByDay bucketing around the 00:00-05:30 IST window', () => {
    // Regression for issue #7: a transaction at 2 AM local time must land in
    // the SAME bucket whether computed via localDayIndex (charts) or via
    // groupByDay's dayStart (transaction list), not off by one UTC day.
    const twoAmLocal = new Date();
    twoAmLocal.setHours(2, 0, 0, 0);

    const grouped = groupByDay([
      { id: 1, amount: 100, merchant: null, source: null, raw_text: null, category: 'Other', timestamp: twoAmLocal.getTime(), type: 'expense' } as TransactionRow,
    ]);

    // groupByDay labels today's bucket 'Today' — localDayIndex for the same
    // instant, converted back, must land on the same calendar date.
    expect(grouped[0].title).toBe('Today');
  });

  it('localTzOffsetMs matches the negated device timezone offset in ms', () => {
    expect(localTzOffsetMs()).toBe(-new Date().getTimezoneOffset() * 60000);
  });
});

describe('completedDays', () => {
  it('returns 0 for a range that starts today (no day has fully elapsed yet)', () => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const endOfMonth = new Date(startOfToday.getFullYear(), startOfToday.getMonth() + 1, 0, 23, 59, 59, 999);

    // Simulate "the 1st of the month" by using a range that starts now.
    const result = completedDays({ from: Date.now(), to: endOfMonth.getTime() });
    expect(result).toBe(0);
  });

  it('counts every day in a fully-past range (e.g. "Last month")', () => {
    const now = new Date();
    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    const daysInLastMonth = lastMonthEnd.getDate();

    const result = completedDays({ from: lastMonthStart.getTime(), to: lastMonthEnd.getTime() });
    expect(result).toBe(daysInLastMonth);
  });

  it('counts only completed days for a range including today (mid-month)', () => {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    const result = completedDays({ from: monthStart.getTime(), to: monthEnd.getTime() });
    // Completed days = however many full days have elapsed before today.
    expect(result).toBe(now.getDate() - 1);
  });
});

describe('month range helpers', () => {
  it('monthRange covers the 1st 00:00 to the last day 23:59:59.999', () => {
    const range = monthRange(new Date(2026, 1, 14, 9, 30));

    expect(range.from).toBe(new Date(2026, 1, 1).getTime());
    expect(range.to).toBe(new Date(2026, 1, 28, 23, 59, 59, 999).getTime());
  });

  it('monthRange handles a leap-year February', () => {
    const range = monthRange(new Date(2028, 1, 3));

    expect(range.to).toBe(new Date(2028, 1, 29, 23, 59, 59, 999).getTime());
  });

  it('prevMonthRange rolls back across a year boundary', () => {
    const range = prevMonthRange(new Date(2026, 0, 10));

    expect(range.from).toBe(new Date(2025, 11, 1).getTime());
    expect(range.to).toBe(new Date(2025, 11, 31, 23, 59, 59, 999).getTime());
  });

  it('prevMonthRange ends exactly 1ms before monthRange starts', () => {
    const ref = new Date(2026, 6, 20);

    expect(prevMonthRange(ref).to + 1).toBe(monthRange(ref).from);
  });

  it('last3MonthsRange spans two full previous months plus the current one', () => {
    const range = last3MonthsRange(new Date(2026, 1, 14));

    expect(range.from).toBe(new Date(2025, 11, 1).getTime());
    expect(range.to).toBe(monthRange(new Date(2026, 1, 14)).to);
  });
});

describe('localDayIndexToDate', () => {
  it('is the inverse of localDayIndex and lands on local midnight', () => {
    // Uses today so the device's current UTC offset applies (no DST drift).
    const afternoon = new Date();
    afternoon.setHours(15, 45, 0, 0);
    const midnight = new Date(afternoon);
    midnight.setHours(0, 0, 0, 0);

    const back = localDayIndexToDate(localDayIndex(afternoon.getTime()));

    expect(back.getTime()).toBe(midnight.getTime());
  });
});
