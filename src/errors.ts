import type { ContentfulStatusCode } from "hono/utils/http-status";

export class AppError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code?: string;
  readonly details?: unknown;
  readonly retryAfterSeconds?: number;

  constructor(
    status: ContentfulStatusCode,
    message: string,
    code?: string,
    retryAfterSeconds?: number,
    details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.details = details;
  }
}
