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
