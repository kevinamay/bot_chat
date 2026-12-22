/**
 * Hierarki error HTTP bertipe agar handler API memetakan status code secara eksplisit tanpa regex pesan.
 */
export class HttpError extends Error {
  constructor(statusCode, message, extra = {}) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    Object.assign(this, extra);
  }
}

export class BadRequestError extends HttpError {
  constructor(message) {
    super(400, message);
  }
}

export class UnauthorizedError extends HttpError {
  constructor(message) {
    super(401, message);
  }
}

export class ForbiddenError extends HttpError {
  constructor(message) {
    super(403, message);
  }
}

export class NotFoundError extends HttpError {
  constructor(message) {
    super(404, message);
  }
}

export class LockConflictError extends HttpError {
  constructor(message, assignedTo = null) {
    super(409, message, { assignedTo });
  }
}
