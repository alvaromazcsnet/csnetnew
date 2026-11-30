/**
 * Errors the person can act on. Their messages are safe to show to the person and to an AI assistant.
 */
export class UserError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'invalid' | 'conflict' | 'forbidden' | 'expired',
  ) {
    super(message);
    this.name = 'UserError';
  }
}

export const notFound = (message: string) => new UserError(message, 'not_found');
export const invalid = (message: string) => new UserError(message, 'invalid');
export const conflict = (message: string) => new UserError(message, 'conflict');
export const forbidden = (message: string) => new UserError(message, 'forbidden');
export const expired = (message: string) => new UserError(message, 'expired');
