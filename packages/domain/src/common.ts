export class DomainError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public currentVersion?: number,
  ) {
    super(message);
  }
}
export function requireVersion(actual: number, expected: number | undefined) {
  if (expected !== actual)
    throw new DomainError('VERSION_CONFLICT', '内容已更新，请检查当前版本', 409, actual);
}
