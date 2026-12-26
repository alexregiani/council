// What an AI hands in, made up from the schema it was given.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function separateArbiter(root: string) {
  const path = join(root, "seats.json");
  const config = JSON.parse(readFileSync(path, "utf8"));
  config.arbiter = { id: "grok", name: "Test arbiter", instance: "gateway", model: "grok-test", options: {} };
  writeFileSync(path, JSON.stringify(config));
}

type Schema = {
  type: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: string[];
};

/** Something that fits. `give` can answer for any key, and everything else gets the simplest value. */
export const fill = (schema: Schema, give: (key: string, path: string) => unknown = () => undefined, path = ""): unknown => {
  const own = give(path.split(".").at(-1)!, path);
  if (own !== undefined) return own;
  if (schema.enum !== undefined) return schema.enum[0];
  switch (schema.type) {
    case "object":
      return Object.fromEntries(
        Object.entries(schema.properties!).map(([key, each]) => [key, fill(each, give, path === "" ? key : `${path}.${key}`)]),
      );
    case "array":
      return [];
    case "boolean":
      return false;
    case "integer":
      return 7;
    default:
      return `Words for ${path}.`;
  }
};

/** Why a value does not fit, or null. As strict as T3 Code: no key missing, none too many. */
export const misfit = (schema: Schema & { maxItems?: number; required?: string[] }, value: any, path = "value"): string | null => {
  if (schema.enum !== undefined && !schema.enum.includes(value)) return `${path} is not one of ${schema.enum}`;
  switch (schema.type) {
    case "object": {
      const keys = Object.keys(schema.properties!);
      if (typeof value !== "object" || value === null) return `${path} is not an object`;
      if (Object.keys(value).sort().join() !== [...keys].sort().join()) return `${path} has ${Object.keys(value)}, not ${keys}`;
      return keys.map((key) => misfit(schema.properties![key], value[key], `${path}.${key}`)).find((each) => each !== null) ?? null;
    }
    case "array":
      if (!Array.isArray(value) || value.length > (schema.maxItems ?? Infinity)) return `${path} is not a list that fits`;
      return value.map((each, at) => misfit(schema.items!, each, `${path}[${at}]`)).find((each) => each !== null) ?? null;
    case "integer":
      return Number.isInteger(value) && value >= 0 && value <= 10 ? null : `${path} is not a score`;
    default:
      return typeof value === schema.type ? null : `${path} is not a ${schema.type}`;
  }
};

export const contextIdIn = (brief: string): string =>
  /Context ID: (\w+)/.exec(readFileSync(`${/`([^`]+\/dossier)`/.exec(brief)![1]}/INDEX.md`, "utf8"))![1];
