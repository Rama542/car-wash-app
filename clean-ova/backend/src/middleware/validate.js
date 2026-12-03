import { z } from 'zod';

const SOURCES = new Set(['body', 'query', 'params']);

/**
 * validate(schema)            -> validates req.body (original behaviour)
 * validate(schema, 'params')  -> validates req.params, 'query' -> req.query
 * The parsed (stripped, coerced) value replaces the original, so unknown keys never
 * reach a controller (no mass assignment).
 */
export const validate = (schema, source = 'body') => {
  if (!SOURCES.has(source)) throw new Error(`validate: unknown source ${source}`);
  return (req, res, next) => {
    const result = schema.safeParse(req[source] ?? {});
    if (!result.success) return res.status(422).json({ error: 'Invalid request', details: result.error.flatten() });
    if (source === 'query') Object.defineProperty(req, 'query', { value: result.data, writable: true, configurable: true, enumerable: true });
    else req[source] = result.data;
    next();
  };
};

/** Positive integer id that also accepts numeric strings ("12") but rejects "", null, "1e3", "0x1", "1.5". */
export const idParam = z.union([z.number(), z.string().regex(/^\d{1,15}$/)])
  .transform(Number)
  .pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER));

/** Validates `:id` route params. */
export const idParams = z.object({ id: idParam });
