import type { Args, InputSchema } from "./types";

/**
 * Checks arguments against a tool's schema. Returns null when they pass, or a
 * plain message naming the first problem. The message names the argument but
 * never repeats its value.
 */
export function validateArgs(schema: InputSchema, args: Args): string | null {
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(schema.properties, key)) return `Unknown argument "${safeName(key)}".`;
  }
  for (const key of schema.required ?? []) {
    if (args[key] === undefined) return `Argument "${key}" is required.`;
  }
  for (const [key, prop] of Object.entries(schema.properties)) {
    const value = args[key];
    if (value === undefined) continue;
    if (prop.type === "string") {
      if (typeof value !== "string") return `Argument "${key}" must be a string.`;
      if (value.length > prop.maxLength) return `Argument "${key}" is too long (at most ${prop.maxLength} characters).`;
      if (value.length < (prop.minLength ?? 0)) return `Argument "${key}" is too short.`;
      if (prop.enum && !prop.enum.includes(value)) return `Argument "${key}" must be one of: ${prop.enum.join(", ")}.`;
      if (prop.pattern && !new RegExp(prop.pattern).test(value)) return `Argument "${key}" is not in the expected form.`;
    } else if (prop.type === "integer") {
      if (typeof value !== "number" || !Number.isInteger(value)) return `Argument "${key}" must be a whole number.`;
      if (value < prop.minimum || value > prop.maximum) return `Argument "${key}" must be between ${prop.minimum} and ${prop.maximum}.`;
    } else if (typeof value !== "boolean") {
      return `Argument "${key}" must be true or false.`;
    }
  }
  return null;
}

function safeName(s: string): string {
  return s.replace(/[^\w-]/g, "?").slice(0, 40);
}
