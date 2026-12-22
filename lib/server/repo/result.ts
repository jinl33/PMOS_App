/**
 * Expected repository failures, returned (not thrown) so route handlers map
 * them to an ApiError explicitly. Unexpected DB errors still throw (→ 500).
 * Messages describe the rule, never submitted values.
 */
export type RepoErrorCode = "not_found" | "validation_error" | "conflict";

export type RepoResult<T> = { ok: true; value: T } | { ok: false; code: RepoErrorCode; message: string };

export const repoOk = <T>(value: T): RepoResult<T> => ({ ok: true, value });

export const repoFail = <T = never>(code: RepoErrorCode, message: string): RepoResult<T> => ({
  ok: false,
  code,
  message,
});
