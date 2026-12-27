// budgets.ts reads budgets and the month summary from db.ts (op-sqlite, a
// native module that can't run under Jest). Mock db so the spend-vs-limit
// assembly can be checked on its own.

jest.mock('../db', () => ({
  OVERALL_BUDGET_KEY: '__overall__',
  getBudgets: jest.fn(() => []),
  getSummary: jest.fn(),
}));

import { computeBudgetStatus } from '../budgets';
import { getBudgets, getSummary, OVERALL_BUDGET_KEY } from '../db';
import type { Summary } from '../db';

const mockedBudgets = getBudgets as jest.Mock;
const mockedSummary = getSummary as jest.Mock;

function summary(overrides: Partial<Summary> = {}): Summary {
  return {
    spent: 0,
    received: 0,
    net: 0,
    invested: 0,
    fromFamily: 0,
    earned: 0,
    transferred: 0,
    byCategory: [],
    byDay: [],
    ...overrides,
  };
}

describe('computeBudgetStatus', () => {
  beforeEach(() => {
    mockedBudgets.mockClear();
    mockedSummary.mockClear();
  });

  it('returns no overall and no categories when nothing is configured', () => {
    mockedBudgets.mockReturnValue([]);
    mockedSummary.mockReturnValue(summary({ spent: 1200 }));

    expect(computeBudgetStatus(new Date(2026, 6, 15))).toEqual({
      overall: null,
      categories: [],
    });
  });

  it('uses total spend for the overall limit and per-category spend for the rest', () => {
    mockedBudgets.mockReturnValue([
      { category: OVERALL_BUDGET_KEY, monthly_limit: 20000 },
      { category: 'Food', monthly_limit: 4000 },
      { category: 'Shopping', monthly_limit: 3000 },
    ]);
    mockedSummary.mockReturnValue(
      summary({
        spent: 9500,
        byCategory: [
          { category: 'Food', total: 4200 },
          { category: 'Transport', total: 800 },
        ],
      }),
    );

    const status = computeBudgetStatus(new Date(2026, 6, 15));

    expect(status.overall).toEqual({ limit: 20000, spent: 9500 });
    expect(status.categories).toEqual([
      { category: 'Food', limit: 4000, spent: 4200 },
      // Budgeted but no spend yet this month.
      { category: 'Shopping', limit: 3000, spent: 0 },
    ]);
  });

  it('skips budgets with a zero or negative limit', () => {
    mockedBudgets.mockReturnValue([
      { category: OVERALL_BUDGET_KEY, monthly_limit: 0 },
      { category: 'Food', monthly_limit: 0 },
      { category: 'Bills', monthly_limit: -5 },
    ]);
    mockedSummary.mockReturnValue(summary({ spent: 500 }));

    expect(computeBudgetStatus(new Date(2026, 6, 15))).toEqual({
      overall: null,
      categories: [],
    });
  });

  it('queries the calendar month of the reference date', () => {
    mockedBudgets.mockReturnValue([]);
    mockedSummary.mockReturnValue(summary());

    computeBudgetStatus(new Date(2026, 1, 10));

    expect(mockedSummary).toHaveBeenCalledWith({
      from: new Date(2026, 1, 1).getTime(),
      to: new Date(2026, 1, 28, 23, 59, 59, 999).getTime(),
    });
  });
});
