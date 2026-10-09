/** The flat JSON-schema subset used by every text-model route; Zod still validates answers. */
type Schema = Record<string, unknown>;

const record = (value: unknown): value is Schema =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Inline local definitions and express nullable values with a type array, never a union. */
export function flatOutputSchema(schema: Schema): Schema {
  const visit = (value: unknown, references: string[] = []): unknown => {
    if (Array.isArray(value)) return value.map((entry) => visit(entry, references));
    if (!record(value)) return value;
    if (typeof value.$ref === 'string') {
      const ref = value.$ref;
      if (!ref.startsWith('#/') || references.includes(ref))
        throw new Error('Model output schemas cannot use external or recursive references');
      let target: unknown = schema;
      for (const part of ref.slice(2).split('/'))
        target = record(target) ? target[part.replaceAll('~1', '/').replaceAll('~0', '~')] : undefined;
      if (!record(target)) throw new Error(`Model output schema reference is missing: ${ref}`);
      const siblings = { ...value };
      delete siblings.$ref;
      return visit({ ...target, ...siblings }, [...references, ref]);
    }
    const { anyOf, oneOf } = value;
    const rest = Object.fromEntries(
      Object.entries(value).filter(([key]) => !['$defs', 'definitions', 'anyOf', 'oneOf'].includes(key)),
    );
    const branches = anyOf ?? oneOf;
    if (branches !== undefined) {
      if (!Array.isArray(branches)) throw new Error('Invalid model output schema union');
      const variants = branches.map((branch) => visit(branch, references));
      const nonNull = variants.filter((branch) => !record(branch) || branch.type !== 'null');
      if (variants.length !== 2 || nonNull.length !== 1 || !record(nonNull[0]))
        throw new Error('Model output schemas need a plain object, not alternative shapes');
      const base = nonNull[0];
      const types = Array.isArray(base.type) ? base.type : [base.type];
      if (types.some((type) => typeof type !== 'string')) throw new Error('Nullable schema needs a type');
      const { const: constant, ...shape } = base;
      return {
        ...shape,
        ...(visit(rest, references) as Schema),
        type: [...new Set([...types, 'null'])],
        ...(Array.isArray(base.enum)
          ? { enum: [...base.enum, null] }
          : constant !== undefined
            ? { enum: [constant, null] }
            : {}),
      };
    }
    return Object.fromEntries(Object.entries(rest).map(([key, entry]) => [key, visit(entry, references)]));
  };
  const result = visit(schema) as Schema;
  if (result.type !== 'object') throw new Error('Model output schema must be a plain object');
  return result;
}
