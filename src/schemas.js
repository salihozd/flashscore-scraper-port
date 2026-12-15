"use strict";
/** Request validation (port of flashscore/schemas.py + schema_fields.py,
 * without marshmallow). Every schema's load() output is the options object
 * its endpoint function takes. Unknown query params are rejected so typos
 * surface as 400s. See schemas.py in the Python original.
 */

const refs = require("./refs");

class ValidationError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = "ValidationError";
    this.field = field;
  }
}

// ---- field factories ----------------------------------------------------------------

/** Whitespace-collapsed string; empty -> error when required, else null. */
function string({ required = true, default: dflt = null, minLength = null, maxLength = null, pattern = null, patternError = null } = {}) {
  return {
    deserialize(value) {
      if (value == null) {
        if (required) throw new ValidationError("Missing data for required field.");
        return dflt;
      }
      const text = String(value).split(/\s+/).join(" ").trim();
      if (!text) {
        if (required) throw new ValidationError("Must not be empty.");
        return null;
      }
      if (minLength != null && text.length < minLength) {
        throw new ValidationError(`Shorter than minimum length ${minLength}.`);
      }
      if (maxLength != null && text.length > maxLength) {
        throw new ValidationError(`Longer than maximum length ${maxLength}.`);
      }
      if (pattern && !(new RegExp(`^(?:${pattern})$`)).test(text)) {
        throw new ValidationError(patternError || "Invalid value.");
      }
      return text;
    },
  };
}

/** Free-text search term, required, 1-200 chars. */
function queryField({ maxLength = 200 } = {}) {
  return string({ required: true, minLength: 1, maxLength });
}

/** ONE param that accepts a bare id OR a full site link. */
function ref(resolver) {
  return {
    deserialize(value) {
      if (value == null) throw new ValidationError("Missing data for required field.");
      const text = String(value).split(/\s+/).join(" ").trim();
      if (!text) throw new ValidationError("Must not be empty.");
      try {
        return resolver(text);
      } catch (e) {
        throw new ValidationError(e.message);
      }
    },
  };
}

/** Sport as an id, slug or name -> the numeric id. */
function sport({ required = true } = {}) {
  return {
    deserialize(value) {
      if (value == null || String(value).trim() === "") {
        if (required) throw new ValidationError("Missing data for required field.");
        return null;
      }
      try {
        return refs.resolveSport(String(value).trim());
      } catch (e) {
        throw new ValidationError(e.message);
      }
    },
  };
}

/** Case-insensitive choice. `choices` is a list of public values, OR an
 * object {public value: upstream token} in which case the mapped token is
 * returned. Returns the default when the param is absent. */
function choice(choices, { default: dflt = null } = {}) {
  const valueMap = (choices && !Array.isArray(choices)) ? choices : null;
  const keys = valueMap ? Object.keys(valueMap) : choices;
  const lookup = {};
  for (const k of keys) lookup[String(k).toLowerCase()] = k;
  return {
    deserialize(value) {
      if (value == null) return dflt;
      const text = String(value).split(/\s+/).join(" ").trim();
      if (!text) return dflt;
      const key = lookup[text.toLowerCase()];
      if (key == null) {
        throw new ValidationError(`Must be one of: ${keys.map((c) => String(c).toLowerCase()).join(", ")}.`);
      }
      return valueMap ? valueMap[key] : String(key).toLowerCase();
    },
  };
}

/** 1-based page, default 1, capped at maxPage. */
function page({ maxPage = 100 } = {}) {
  return {
    deserialize(value) {
      if (value == null) return 1;
      const n = parseInt(String(value).trim(), 10);
      if (Number.isNaN(n) || n < 1 || n > maxPage) {
        throw new ValidationError(`Must be an integer between 1 and ${maxPage}.`);
      }
      return n;
    },
  };
}

/** Maximum number of results. */
function limit({ default: dflt = 10, maxSize = 50 } = {}) {
  return {
    deserialize(value) {
      if (value == null) return dflt;
      const n = parseInt(String(value).trim(), 10);
      if (Number.isNaN(n) || n < 1 || n > maxSize) {
        throw new ValidationError(`Must be an integer between 1 and ${maxSize}.`);
      }
      return n;
    },
  };
}

// ---- loading --------------------------------------------------------------------------

/** Validate a query object. Returns {data} or {error} where error is the 400
 * body {"error": "Invalid parameters: …", "errors": {field: [msgs]}}.
 * `schema.validate` is an optional cross-field function throwing
 * ValidationError(msg, field). */
function loadQuery(schema, query) {
  const data = {};
  const errors = {};
  for (const [field, descriptor] of Object.entries(schema.fields || {})) {
    const has = Object.prototype.hasOwnProperty.call(query, field);
    try {
      const value = descriptor.deserialize(has ? query[field] : null);
      data[field] = value;
    } catch (e) {
      if (e instanceof ValidationError) errors[field] = [e.message];
      else throw e;
    }
  }
  // Unknown params are rejected (a typo must not silently no-op).
  for (const key of Object.keys(query)) {
    if (!schema.fields || !Object.prototype.hasOwnProperty.call(schema.fields, key)) {
      errors[key] = ["Unknown field."];
    }
  }
  if (schema.validate && !Object.keys(errors).length) {
    try {
      schema.validate(data);
    } catch (e) {
      if (e instanceof ValidationError) errors[e.field || "_schema"] = [e.message];
      else throw e;
    }
  }
  if (Object.keys(errors).length) {
    const flat = Object.entries(errors)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(" ") : v}`)
      .join("; ");
    return { error: { error: `Invalid parameters: ${flat}`, errors } };
  }
  return { data };
}

module.exports = {
  ValidationError, string, queryField, ref, sport, choice, page, limit,
  loadQuery,
};

