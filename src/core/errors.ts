export type LocaErrorCode =
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'APPROVAL_REQUIRED'
  | 'SANDBOX_VIOLATION'
  | 'FIT_CHECK_FAILED'
  | 'UNSUPPORTED_FORMAT'
  | 'CHECKSUM_MISMATCH'
  | 'DOWNLOAD_FAILED'
  | 'CANCELLED'
  | 'CONTEXT_OVERFLOW'
  | 'COMPACTION_INTEGRITY'
  | 'STATE_TRANSITION'
  | 'ENGINE_UNAVAILABLE'
  | 'GIT_UNAVAILABLE'
  | 'PLUGIN_DENIED'
  | 'PLUGIN_FAILED'
  | 'NOT_IMPLEMENTED'
  | 'VERIFICATION'
  | 'SECRET_DETECTED'
  | 'TOOL_TIMEOUT'
  | 'SANDBOX_TIMEOUT'
  | 'SECRET_UNAVAILABLE'
  | 'UPDATE_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'NETWORK'
  | 'INTERNAL';

export class LocaError extends Error {
  readonly code: LocaErrorCode;
  readonly userMessage: string;
  readonly details?: Record<string, unknown>;
  readonly recoverable: boolean;

  constructor(
    code: LocaErrorCode,
    userMessage: string,
    options: { details?: Record<string, unknown>; recoverable?: boolean; cause?: unknown } = {},
  ) {
    super(userMessage, { cause: options.cause });
    this.name = 'LocaError';
    this.code = code;
    this.userMessage = userMessage;
    this.details = options.details;
    this.recoverable = options.recoverable ?? true;
  }
}

export function isLocaError(value: unknown): value is LocaError {
  return value instanceof LocaError;
}

export function toLocaError(value: unknown): LocaError {
  if (isLocaError(value)) return value;
  if (value instanceof Error) {
    return new LocaError('INTERNAL', value.message, { cause: value, recoverable: false });
  }
  return new LocaError('INTERNAL', String(value), { recoverable: false });
}
