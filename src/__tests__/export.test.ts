// export.ts pulls in db.ts (op-sqlite, a native module that can't run under
// Jest) and native/FileModule (react-native NativeModules). Mock both so the
// pure serializers and the restore validation loop can be exercised directly.

jest.mock('../db', () => ({
  getAll: jest.fn(() => []),
  insertTransaction: jest.fn(() => true),
}));

jest.mock('../native/FileModule', () => ({
  saveTextFile: jest.fn(() => Promise.resolve(true)),
  pickTextFile: jest.fn(() => Promise.resolve(null)),
}));

import { buildCsv, buildJson, restoreFromJson } from '../export';
import { insertTransaction } from '../db';
import { pickTextFile } from '../native/FileModule';
import type { TransactionRow } from '../db';

const mockedInsert = insertTransaction as jest.Mock;
const mockedPick = pickTextFile as jest.Mock;

function row(overrides: Partial<TransactionRow> = {}): TransactionRow {
  return {
    id: 1,
    amount: 250,
    merchant: 'SWIGGY',
    source: 'HDFCBK',
    raw_text: 'Rs.250 debited at SWIGGY',
    category: 'Food',
    timestamp: Date.UTC(2026, 6, 12, 10, 30),
    type: 'expense',
    counterparty: null,
    note: null,
    ...overrides,
  };
}

describe('buildCsv', () => {
  it('writes the header and one CRLF-terminated line per row', () => {
    const csv = buildCsv([row(), row({ id: 2, amount: 99 })]);
    const lines = csv.split('\r\n');

    expect(lines[0]).toBe(
      'id,timestamp,amount,type,category,merchant,counterparty,source,note,raw_text',
    );
    expect(lines).toHaveLength(4); // header + 2 rows + trailing empty string
    expect(lines[3]).toBe('');
  });

  it('formats the timestamp as an ISO date and leaves null fields empty', () => {
    const csv = buildCsv([row()]);
    const line = csv.split('\r\n')[1];

    expect(line).toBe(
      '1,2026-07-12,250,expense,Food,SWIGGY,,HDFCBK,,Rs.250 debited at SWIGGY',
    );
  });

  it('quotes fields containing commas, quotes or newlines (RFC 4180)', () => {
    const csv = buildCsv([
      row({
        merchant: 'Cafe, Bar',
        note: 'said "thanks"',
        raw_text: 'line one\nline two',
      }),
    ]);

    expect(csv).toContain('"Cafe, Bar"');
    expect(csv).toContain('"said ""thanks"""');
    expect(csv).toContain('"line one\nline two"');
  });

  it('neutralises spreadsheet formulas in text taken from SMS (CSV injection)', () => {
    const csv = buildCsv([
      row({
        merchant: '=HYPERLINK("http://evil.example","x")',
        counterparty: '@SUM(1+1)',
        source: '+919876543210',
        note: '-2+3',
        raw_text: '\t=1+1',
      }),
    ]);
    const line = csv.split('\r\n')[1];

    expect(line).toContain('"\'=HYPERLINK(""http://evil.example"",""x"")"');
    expect(line).toContain(",'@SUM(1+1),");
    expect(line).toContain(",'+919876543210,");
    expect(line).toContain(",'-2+3,");
    expect(line).toContain("'\t=1+1");
    expect(line).not.toMatch(/,=|,\+|,-|,@/);
  });

  it('leaves numbers and ordinary text unchanged by the formula guard', () => {
    const line = buildCsv([row({ amount: 250, merchant: 'SWIGGY' })]).split('\r\n')[1];
    expect(line).toBe('1,2026-07-12,250,expense,Food,SWIGGY,,HDFCBK,,Rs.250 debited at SWIGGY');
  });

  it('returns only the header for an empty list', () => {
    expect(buildCsv([])).toBe(
      'id,timestamp,amount,type,category,merchant,counterparty,source,note,raw_text\r\n',
    );
  });
});

describe('buildJson', () => {
  it('wraps rows in a version 1 envelope with an ISO export time', () => {
    const rows = [row(), row({ id: 2 })];
    const parsed = JSON.parse(buildJson(rows));

    expect(parsed.version).toBe(1);
    expect(typeof parsed.exportedAt).toBe('string');
    expect(new Date(parsed.exportedAt).toISOString()).toBe(parsed.exportedAt);
    expect(parsed.transactions).toEqual(rows);
  });
});

describe('restoreFromJson', () => {
  beforeEach(() => {
    mockedInsert.mockClear();
    mockedPick.mockClear();
    mockedInsert.mockReturnValue(true);
  });

  it('is a no-op when the user cancels the picker', async () => {
    mockedPick.mockResolvedValueOnce(null);

    await expect(restoreFromJson()).resolves.toEqual({ added: 0, total: 0 });
    expect(mockedInsert).toHaveBeenCalledTimes(0);
  });

  it('rejects a file that is not JSON', async () => {
    mockedPick.mockResolvedValueOnce('not json at all');

    await expect(restoreFromJson()).rejects.toThrow('not valid JSON');
  });

  it('rejects an unknown envelope version', async () => {
    mockedPick.mockResolvedValueOnce(JSON.stringify({ version: 2, transactions: [] }));

    await expect(restoreFromJson()).rejects.toThrow('Unrecognised backup format');
  });

  it('skips invalid rows, strips ids and bypasses soft dedup', async () => {
    mockedPick.mockResolvedValueOnce(
      buildJson([
        row({ id: 7, channel: 'sms', category_source: 'manual' }),
        { amount: 'oops' } as unknown as TransactionRow,
        row({ id: 8, type: 'bogus' as unknown as TransactionRow['type'] }),
      ]),
    );

    const result = await restoreFromJson();

    expect(result).toEqual({ added: 1, total: 1 });
    expect(mockedInsert).toHaveBeenCalledTimes(1);
    const [tx, options] = mockedInsert.mock.calls[0];
    expect(tx.id).toBeUndefined();
    expect(tx.channel).toBe('sms');
    expect(tx.category_source).toBe('manual');
    expect(options).toEqual({ skipSoftDedup: true });
  });

  it('counts rows the strict dedup key ignored as total but not added', async () => {
    mockedInsert.mockReturnValue(false);
    mockedPick.mockResolvedValueOnce(buildJson([row(), row({ id: 2 })]));

    await expect(restoreFromJson()).resolves.toEqual({ added: 0, total: 2 });
  });

  it('drops an unknown channel value to null', async () => {
    mockedPick.mockResolvedValueOnce(
      buildJson([row({ channel: 'carrier-pigeon' as unknown as TransactionRow['channel'] })]),
    );

    await restoreFromJson();

    expect(mockedInsert.mock.calls[0][0].channel).toBeNull();
  });
});
