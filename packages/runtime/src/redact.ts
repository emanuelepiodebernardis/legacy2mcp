// Masks what must not reach a model: credentials and personal contacts. It runs on a recording before anything reads
// it, and again on every result the server returns, since a page can hold a new address the recording did not.
// Prices, dates, page counts and ids stay: a digit run is masked only when it reads as a phone, a card or an IBAN.

const TOKENS: [RegExp, string][] = [
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '[token]'],
  [/\b(?:sk|pk|rk)[-_][\w-]{16,}|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{30,}/g, '[token]'],
  [/\bBearer\s+[\w.~+/=-]{12,}/gi, 'Bearer [token]'],
  [/\b(?=[a-f\d]*\d)[a-f\d]{32,}\b/gi, '[token]'],
];
const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,8}/gu;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z\d]{4}){2,7}(?: ?[A-Z\d]{1,3})?\b/g;
const DIGIT_RUN = /(?<![\p{L}\p{N}.,])\+?\(?\d[\d ()./-]{6,22}\d(?![\p{L}\p{N}])/gu;
// Opening hours, dates, years and prices, two or more in a row: "9.30 - 12.30 / 14.00 - 18.00".
const PLAIN_NUMBER = String.raw`(?:\d{1,4}\.\d{2}|\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?|(?:1[5-9]|20)\d{2})`;
const RANGE = String.raw`(?<![\p{L}\p{N}.,+(])${PLAIN_NUMBER}(?: ?[-/] ?${PLAIN_NUMBER})+(?![\p{L}\p{N}]|[ ()./-]{1,3}\d)`;
const RANGE_OR_RUN = new RegExp(`(${RANGE})|${DIGIT_RUN.source}`, 'gu');
const DATE = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$|^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/;

function luhn(digits: string): boolean {
  let sum = 0;
  for (const [index, digit] of [...digits].reverse().entries()) {
    const value = Number(digit) * (index % 2 ? 2 : 1);
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0;
}

function maskDigits(run: string): string {
  const digits = run.replace(/\D/g, '');
  if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return '[card]';
  if (DATE.test(run.trim()) || digits.length < 8 || digits.length > 15) return run;
  // A bare run of digits is an id or an ISBN. A phone is written with a plus, a leading zero or separators.
  return /^\+|^\(?0|[ ()/-]/.test(run) ? '[phone]' : run;
}

const lowered = (contacts: readonly string[]) => new Set(contacts.map((contact) => contact.toLowerCase()));

/** Tokens and email addresses only. For addresses of pages, where a run of digits is part of the address. */
export function redactAddress(text: string, publicContacts: readonly string[] = []): string {
  const kept = lowered(publicContacts);
  let clean = text;
  for (const [pattern, mask] of TOKENS) clean = clean.replace(pattern, mask);
  return clean.replace(EMAIL, (email) => (kept.has(email.toLowerCase()) ? email : '[email]'));
}

export function redactText(text: string, publicContacts: readonly string[] = []): string {
  const kept = lowered(publicContacts);
  return redactAddress(text, publicContacts)
    .replace(IBAN, (iban) => (iban.replace(/\D/g, '').length >= 10 ? '[iban]' : iban))
    .replace(RANGE_OR_RUN, (run: string, range?: string) => (range || kept.has(run.toLowerCase()) ? run : maskDigits(run)));
}

const SECRET_NAME = /(?:^|[_\-.\[])(?:pass(?:word|wd)?|pwd|secret|token|csrf|xsrf|nonce|auth|authorization|session|sess|sid|phpsessid|jsessionid|api_?key|otp|pin|cvv|cvc)(?:$|[_\-.\]])/i;
// `sessionId`, `csrfToken` and `apiKey` read as `session_Id`, `csrf_Token` and `api_Key`.
export const isSecretName = (name: string): boolean => (
  SECRET_NAME.test(name) || SECRET_NAME.test(name.replace(/([a-z\d])([A-Z])/g, '$1_$2'))
);

/** A JSON value with secrets masked by name and contacts masked by shape. Numbers and structure stay. */
export function redactJson(value: unknown, publicContacts: readonly string[] = []): unknown {
  if (typeof value === 'string') return redactText(value, publicContacts);
  if (Array.isArray(value)) return value.map((item) => redactJson(item, publicContacts));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => (
      [redactText(key, publicContacts), isSecretName(key) && item !== null && typeof item !== 'object' ? '[secret]' : redactJson(item, publicContacts)]
    )));
  }
  return value;
}

/**
 * What a stranger wrote, without what a stranger must not decide: numbers, which are prices, codes and phones, and
 * addresses.
 */
export const opinionOnly = (text: string): string => redactText(text)
  .replace(/\b(?:https?:\/\/|www\.)\S+|(?<![\w.@-])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:\/\S*)?/giu, '[link]')
  .replace(/\p{N}+(?:[.,:/]\p{N}+)*/gu, '[number]');
