"use strict";
/** Shared failure taxonomy (port of scraper_errors.py).
 *
 *   UpstreamError   transport failure / 5xx            -> 502, retryable
 *   Blocked         anti-bot challenge / 403 / 429     -> 502, retryable
 *   BadRequest      upstream rejected the params        -> 400, never retried
 *   NotFound        entity / page does not exist        -> 404, never retried
 */

class UpstreamError extends Error {
  constructor(message) {
    super(message);
    this.name = "UpstreamError";
  }
}

class Blocked extends UpstreamError {
  constructor(message) {
    super(message);
    this.name = "Blocked";
  }
}

class BadRequest extends Error {
  constructor(message) {
    super(message);
    this.name = "BadRequest";
  }
}

class NotFound extends Error {
  constructor(message) {
    super(message);
    this.name = "NotFound";
  }
}

/** The Python version raises ValueError for bad ids / unusable combinations;
 * routes map it to HTTP 400. */
class ValueError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValueError";
  }
}

module.exports = { UpstreamError, Blocked, BadRequest, NotFound, ValueError };

