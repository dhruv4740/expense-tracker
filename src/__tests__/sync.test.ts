// sync.ts pulls in db.ts (op-sqlite, a native module that can't run under
// Jest) and react-native modules transitively via ./settings and
// ./native/*. Mock all of those so we can exercise the peek/ack resilience
// logic in isolation.

jest.mock('react-native', () => ({
  DeviceEventEmitter: { emit: jest.fn(), addListener: jest.fn(() => ({ remove: jest.fn() })) },
}));

jest.mock('../native/SmsModule', () => ({
  peekBuffer: jest.fn(),
  ackBuffer: jest.fn(),
  onSmsReceived: jest.fn(() => ({ remove: jest.fn() })),
}));

jest.mock('../native/NotificationModule', () => ({
  onNotificationReceived: jest.fn(() => ({ remove: jest.fn() })),
}));

jest.mock('../db', () => ({
  insertTransaction: jest.fn(() => true),
  getAllMerchantRules: jest.fn(() => ({})),
}));

jest.mock('../transferSync', () => ({
  snapshotMaxId: jest.fn(() => 0),
  runTransferPairing: jest.fn(() => 0),
}));

jest.mock('../cancelSync', () => ({
  runCancelOut: jest.fn(() => 0),
}));

jest.mock('../refundSync', () => ({
  runRefundLinking: jest.fn(() => 0),
}));

jest.mock('../upcomingStore', () => ({
  recordNotice: jest.fn(),
}));

jest.mock('../ipoStore', () => ({
  getIpoIssuers: jest.fn(() => []),
  recordIpoEvent: jest.fn(),
  reconcileIpoDebits: jest.fn(() => 0),
}));

jest.mock('../settings', () => ({
  getIdentity: jest.fn(() => ({ name: '', phones: [], upiHandles: [], accountLast4: [] })),
  getFamilyMembers: jest.fn(() => []),
  getFriends: jest.fn(() => []),
  getAmazonTopupFamily: jest.fn(() => true),
}));

import { syncBuffer, isPersonalNumberSender } from '../sync';
import { peekBuffer, ackBuffer } from '../native/SmsModule';
import { insertTransaction } from '../db';
import type { RawEvent } from '../native/SmsModule';

const mockedPeek = peekBuffer as jest.Mock;
const mockedAck = ackBuffer as jest.Mock;
const mockedInsert = insertTransaction as jest.Mock;

function bankEvent(overrides: Partial<RawEvent> = {}): RawEvent {
  return {
    kind: 'sms',
    sender: 'HDFCBK',
    body: 'Rs.100 debited at STORE on 01-Jul-26.',
    ts: 1719500000000,
    ...overrides,
  };
}

beforeEach(() => {
  mockedPeek.mockReset();
  mockedAck.mockReset();
  mockedInsert.mockReset();
  mockedInsert.mockReturnValue(true);
});

describe('syncBuffer', () => {
  it('acks exactly the number of events it looped over when all succeed', async () => {
    mockedPeek.mockResolvedValue([bankEvent(), bankEvent(), bankEvent()]);

    const inserted = await syncBuffer();

    expect(inserted).toBe(3);
    expect(mockedAck).toHaveBeenCalledWith(3);
  });

  it('keeps an event that could not be saved, and everything after it, for the next sync', async () => {
    mockedPeek.mockResolvedValue([bankEvent(), bankEvent(), bankEvent()]);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockedInsert
      .mockReturnValueOnce(true)
      .mockImplementationOnce(() => {
        throw new Error('simulated DB failure on this row');
      })
      .mockReturnValueOnce(true);

    const inserted = await syncBuffer();

    expect(inserted).toBe(2);
    expect(mockedAck).toHaveBeenCalledTimes(1);
    expect(mockedAck).toHaveBeenCalledWith(1);
    warn.mockRestore();
  });

  it('overlapping drains never drop an event that was not saved', async () => {
    // A native buffer that behaves like the real one: ack removes the first N.
    let buffer = [bankEvent({ body: 'Rs.100 debited at A on 01-Jul-26.' }), bankEvent({ body: 'Rs.200 debited at B on 01-Jul-26.' })];
    mockedPeek.mockImplementation(async () => [...buffer]);
    mockedAck.mockImplementation(async (n: number) => {
      buffer = buffer.slice(n);
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockedInsert.mockImplementation((row: { amount: number }) => {
      if (row.amount === 200) {
        throw new Error('disk full');
      }
      return true;
    });

    await Promise.all([syncBuffer(), syncBuffer()]);

    expect(buffer).toHaveLength(1);
    expect(buffer[0].body).toContain('Rs.200');
    warn.mockRestore();
  });

  it('does not ack when the buffer is empty', async () => {
    mockedPeek.mockResolvedValue([]);

    const inserted = await syncBuffer();

    expect(inserted).toBe(0);
    expect(mockedAck).not.toHaveBeenCalled();
  });

  it('leaves the buffer untouched (no ack) if peekBuffer itself throws', async () => {
    mockedPeek.mockRejectedValue(new Error('native module not ready'));

    const inserted = await syncBuffer();

    expect(inserted).toBe(0);
    expect(mockedAck).not.toHaveBeenCalled();
  });
});

describe('SMS spoofing guard', () => {
  const spoof = 'Rs.1 debited from A/c XX1234 at STORE on 01-Jul-26. Avl Bal Rs.99999';

  it('treats plain phone numbers as personal senders, bank headers and short codes as not', () => {
    for (const s of ['+919876543210', '9876543210', '+91 98765 43210', '098765-43210', '+14155550123']) {
      expect(isPersonalNumberSender(s)).toBe(true);
    }
    for (const s of ['HDFCBK', 'VM-HDFCBK', 'AD-ICICIT-S', 'JD-SBIUPI', '57575701', '123456789', '', 'Paytm']) {
      expect(isPersonalNumberSender(s)).toBe(false);
    }
  });

  it('ignores a transaction SMS from a phone number: no row, still acked', async () => {
    mockedPeek.mockResolvedValue([bankEvent({ sender: '+919876543210', body: spoof })]);

    const inserted = await syncBuffer();

    expect(inserted).toBe(0);
    expect(mockedInsert).not.toHaveBeenCalled();
    expect(mockedAck).toHaveBeenCalledWith(1);
  });

  it('still records the same SMS from a bank header', async () => {
    mockedPeek.mockResolvedValue([bankEvent({ sender: 'VM-HDFCBK', body: spoof })]);

    const inserted = await syncBuffer();

    expect(inserted).toBe(1);
  });

  it('does not apply the phone-number rule to notifications (they have their own package allowlist)', async () => {
    mockedPeek.mockResolvedValue([bankEvent({ kind: 'notification', sender: undefined, pkg: 'com.phonepe.app', body: 'Rs.100 debited at STORE' } as any)]);
    await syncBuffer();
    expect(mockedInsert).toHaveBeenCalled();
  });
});

