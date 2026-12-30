/** What a verb or a port returns instead of throwing. */
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

/**
 * A value of `T` that is also known to be a `Kind`, so one kind can't be passed for another:
 * `Nominal<string, 'Domain'>` is a string, but a plain string isn't a `Domain`.
 */
export type Nominal<T, Kind extends string> = T & { readonly __nominal: Kind };

export type Domain = Nominal<string, 'Domain'>;
export const Domain = (value: string): Domain => value as Domain;

export type BaseUrl = Nominal<string, 'BaseUrl'>;
export const BaseUrl = (value: string): BaseUrl => value as BaseUrl;

export type CertificateId = Nominal<number, 'CertificateId'>;
export const CertificateId = (value: number): CertificateId => value as CertificateId;
