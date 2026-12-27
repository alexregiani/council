// Shared strict JSON-Schema DSL used by both Classic Council and Adversarial Tribunal modes.
import type { Schema } from "./t3.ts";

export const TEXT: Schema = { type: "string" };
export const YES: Schema = { type: "boolean" };
export const PCT: Schema = { type: "integer", minimum: 0, maximum: 100 };
export const RUBRIC5: Schema = { type: "integer", minimum: 1, maximum: 5 };
export const oneOf = (...words: string[]): Schema => ({ type: "string", enum: words });
export const list = (items: Schema, most: number): Schema => ({ type: "array", items, maxItems: most });

/** Every key must be present and no extra keys are allowed. */
export const object = (properties: Record<string, Schema>): Schema => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export const each = (keys: string[], entry: Schema): Schema =>
  object(Object.fromEntries(keys.map((key) => [key, entry])));

/** Validate the complete subset emitted by Council at the controller boundary.
 * A transport's promise of structured output is insufficient for cached or custom transports.
 */
export function schemaViolation(schema: Schema, value: unknown, path = "filing"): string | null {
  const fail = (why: string) => path + ": " + why;
  switch (schema.type) {
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return fail("expected an object");
      const entries = Object.entries(schema.properties as Record<string, Schema>);
      if (entries.length !== Object.keys(value).length || entries.some(([key]) => !Object.hasOwn(value, key)))
        return fail("missing or unexpected fields");
      for (const [key, child] of entries) {
        const error = schemaViolation(child, (value as Record<string, unknown>)[key], path + "." + key);
        if (error) return error;
      }
      return null;
    }
    case "array":
      if (!Array.isArray(value) || value.length > Number(schema.maxItems)) return fail("invalid list length or type");
      for (let i = 0; i < value.length; i++) {
        const error = schemaViolation(schema.items as Schema, value[i], path + "[" + i + "]");
        if (error) return error;
      }
      return null;
    case "string":
      return typeof value === "string" && (!Array.isArray(schema.enum) || schema.enum.includes(value))
        ? null
        : fail("expected a permitted string");
    case "boolean":
      return typeof value === "boolean" ? null : fail("expected a boolean");
    case "integer":
      return typeof value === "number" &&
        Number.isSafeInteger(value) &&
        (schema.minimum === undefined || value >= Number(schema.minimum)) &&
        (schema.maximum === undefined || value <= Number(schema.maximum))
        ? null
        : fail("integer out of range");
    default:
      return fail("unsupported schema");
  }
}
