// 结构化错误类型：所有可预期失败都带上稳定错误码，便于 TUI/CLI 呈现与测试断言。
export class AppError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
  toJSON() {
    return { name: this.name, code: this.code, message: this.message, details: this.details };
  }
}

export const ErrorCodes = Object.freeze({
  VALIDATION: 'VALIDATION',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  LOCKED: 'LOCKED',
  READ_ONLY: 'READ_ONLY',
  NESTED_TX: 'NESTED_TX',
  CORRUPT_SNAPSHOT: 'CORRUPT_SNAPSHOT',
  CORRUPT_WAL: 'CORRUPT_WAL',
  UNSUPPORTED_SCHEMA: 'UNSUPPORTED_SCHEMA',
  MIGRATION_FAILED: 'MIGRATION_FAILED',
  PATH_ESCAPE: 'PATH_ESCAPE',
  IO: 'IO',
  AUTH: 'AUTH',
  UNKNOWN: 'UNKNOWN',
});

export function validationError(message, details) {
  return new AppError(ErrorCodes.VALIDATION, message, details);
}

export function notFound(what, id) {
  return new AppError(ErrorCodes.NOT_FOUND, `${what}不存在：${id}`, { what, id });
}

export function asAppError(err) {
  if (err instanceof AppError) return err;
  return new AppError(ErrorCodes.UNKNOWN, err && err.message ? err.message : String(err), {
    cause: err && err.code ? err.code : undefined,
  });
}
