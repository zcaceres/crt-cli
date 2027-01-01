export type RawCtLogEntry = {
  readonly issuer_ca_id: number;
  readonly issuer_name: string;
  readonly common_name: string;
  readonly name_value: string;
  readonly id: number;
  readonly entry_timestamp: string | null;
  readonly not_before: string;
  readonly not_after: string;
  readonly serial_number: string;
  readonly result_count: number;
};

const exampleComExpired: RawCtLogEntry = {
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt Authority X3, Inc., CN=R3",
  common_name: 'example.com',
  name_value: 'example.com\nwww.example.com',
  id: 9876543210,
  entry_timestamp: null,
  not_before: '2025-06-01T00:00:00',
  not_after: '2025-09-01T00:00:00',
  serial_number: '04a1b2c3d4e5f60718293a4b5c6d7e8f',
  result_count: 2,
};

const exampleComActive: RawCtLogEntry = {
  issuer_ca_id: 183267,
  issuer_name: 'C=US, O=Amazon, OU=Server CA 1B, CN=Amazon RSA 2048 M02',
  common_name: 'example.com',
  name_value: 'example.com',
  id: 9876543211,
  entry_timestamp: '2025-11-01T14:22:33.456',
  not_before: '2025-11-01T00:00:00',
  not_after: '2026-06-30T23:59:59',
  serial_number: '0f1e2d3c4b5a69788796a5b4c3d2e1f0',
  result_count: 1,
};

const exampleComWildcard: RawCtLogEntry = {
  issuer_ca_id: 12345,
  issuer_name: 'C=US, O=DigiCert "Test" CA, CN=DigiCert Global G2',
  common_name: '*.example.com',
  name_value: '*.example.com\nMail.Example.COM',
  id: 9876543212,
  entry_timestamp: '2025-04-15T08:00:00.000',
  not_before: '2025-04-15T00:00:00',
  not_after: '2026-04-15T23:59:59',
  serial_number: 'aa11bb22cc33dd44ee55ff6600778899',
  result_count: 1,
};

const dupesFirst: RawCtLogEntry = {
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
  common_name: 'first.dupes.example',
  name_value: 'first.dupes.example',
  id: 7001,
  entry_timestamp: '2025-06-01T00:00:00.000',
  not_before: '2025-06-01T00:00:00',
  not_after: '2026-06-01T00:00:00',
  serial_number: 'aaaa1111',
  result_count: 1,
};

const dupesSecond: RawCtLogEntry = {
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
  common_name: 'second.dupes.example',
  name_value: 'second.dupes.example',
  id: 7002,
  entry_timestamp: '2025-07-01T00:00:00.000',
  not_before: '2025-07-01T00:00:00',
  not_after: '2026-07-01T00:00:00',
  serial_number: 'bbbb2222',
  result_count: 1,
};

const dupesDuplicateSerial: RawCtLogEntry = {
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
  common_name: 'duplicate.dupes.example',
  name_value: 'duplicate.dupes.example',
  id: 7003,
  entry_timestamp: '2025-08-01T00:00:00.000',
  not_before: '2025-08-01T00:00:00',
  not_after: '2026-08-01T00:00:00',
  serial_number: 'aaaa1111',
  result_count: 1,
};

const exampleOrgFirst: RawCtLogEntry = {
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
  common_name: 'example.org',
  name_value: 'example.org',
  id: 1122334455,
  entry_timestamp: '2025-07-01T12:00:00.000',
  not_before: '2025-07-01T00:00:00',
  not_after: '2025-10-01T00:00:00',
  serial_number: 'deadbeef01234567890abcdef0123456',
  result_count: 1,
};

const exampleOrgSecond: RawCtLogEntry = {
  issuer_ca_id: 183267,
  issuer_name: 'C=US, O=Amazon, CN=Amazon RSA 2048 M02',
  common_name: 'www.example.org',
  name_value: 'www.example.org\nstaging.example.org',
  id: 1122334456,
  entry_timestamp: '2025-07-10T09:30:00.000',
  not_before: '2025-07-10T00:00:00',
  not_after: '2026-07-10T23:59:59',
  serial_number: 'cafebabe98765432100fedcba9876543',
  result_count: 2,
};

export const initialSearchFixtures = (): Map<string, readonly RawCtLogEntry[]> =>
  new Map([
    ['example.com', [exampleComExpired, exampleComActive]],
    ['%.example.com', [exampleComExpired, exampleComActive, exampleComWildcard]],
    ['example.org', [exampleOrgFirst, exampleOrgSecond]],
    ['dupes.example', [dupesFirst, dupesSecond, dupesDuplicateSerial]],
    ['no-certs.example', []],
  ]);

const cert9876543210Pem =
  '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----';

const cert9876543211CrlfPem =
  '  \r\n-----BEGIN CERTIFICATE-----\r\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\r\nAQAB\r\n-----END CERTIFICATE-----\r\n  ';

export const initialCertificateFixtures = (): Map<string, string> =>
  new Map([
    ['9876543210', cert9876543210Pem],
    ['9876543211', cert9876543211CrlfPem],
  ]);
