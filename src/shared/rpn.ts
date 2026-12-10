/** Max RPN length accepted from clients (MobiFlight commands are 1024 bytes including the prefix). */
export const MAX_RPN_LENGTH = 1000;

/** Non-empty printable ASCII (plus tab/CR/LF), at most MAX_RPN_LENGTH chars. Used for every client-supplied RPN. */
export const validRpn = (s: string): boolean => s.length > 0 && s.length <= MAX_RPN_LENGTH && /^[ -~\t\r\n]*$/.test(s);

export const INVALID_RPN_MESSAGE = `Invalid RPN (non-empty ASCII, max ${MAX_RPN_LENGTH} chars)`;
