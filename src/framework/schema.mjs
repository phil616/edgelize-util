export function validateSchema(schema, value) {
  if (!schema || typeof schema.parse !== "function") return { ok: true, value };
  return schema.parse(value, "$");
}

export function string() {
  return new StringSchema();
}

export function number() {
  return new NumberSchema();
}

export function boolean() {
  return new BooleanSchema();
}

export function array(itemSchema) {
  return new ArraySchema(itemSchema);
}

export function object(shape, options = {}) {
  return new ObjectSchema(shape, options);
}

export const s = { string, number, boolean, array, object };

class BaseSchema {
  constructor() {
    this.requiredValue = false;
    this.defaultValue = undefined;
    this.descriptionValue = "";
    this.exampleValue = undefined;
  }

  required() {
    this.requiredValue = true;
    return this;
  }

  optional() {
    this.requiredValue = false;
    return this;
  }

  default(value) {
    this.defaultValue = value;
    return this;
  }

  description(value) {
    this.descriptionValue = value;
    return this;
  }

  example(value) {
    this.exampleValue = value;
    return this;
  }

  missing(value, path) {
    if (value !== undefined && value !== null) return null;
    if (this.defaultValue !== undefined) return { ok: true, value: this.defaultValue };
    if (this.requiredValue) return { ok: false, errors: [{ path, code: "required" }] };
    return { ok: true, value: undefined };
  }

  applyOpenApi(schema) {
    if (this.descriptionValue) schema.description = this.descriptionValue;
    if (this.exampleValue !== undefined) schema.example = this.exampleValue;
    return schema;
  }
}

class StringSchema extends BaseSchema {
  constructor() {
    super();
    this.kind = "string";
    this.trimValue = false;
    this.emailValue = false;
    this.minValue = undefined;
    this.maxValue = undefined;
  }

  trim() {
    this.trimValue = true;
    return this;
  }

  email() {
    this.emailValue = true;
    return this;
  }

  min(value) {
    this.minValue = value;
    return this;
  }

  max(value) {
    this.maxValue = value;
    return this;
  }

  parse(value, path) {
    const missing = this.missing(value, path);
    if (missing) return missing;
    if (typeof value !== "string") return fail(path, "string_expected");
    const next = this.trimValue ? value.trim() : value;
    if (this.minValue !== undefined && next.length < this.minValue) return fail(path, "too_short");
    if (this.maxValue !== undefined && next.length > this.maxValue) return fail(path, "too_long");
    if (this.emailValue && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(next)) return fail(path, "invalid_email");
    return { ok: true, value: next };
  }

  toOpenApi() {
    const schema = { type: "string" };
    if (this.emailValue) schema.format = "email";
    if (this.minValue !== undefined) schema.minLength = this.minValue;
    if (this.maxValue !== undefined) schema.maxLength = this.maxValue;
    return this.applyOpenApi(schema);
  }
}

class NumberSchema extends BaseSchema {
  constructor() {
    super();
    this.kind = "number";
    this.integerValue = false;
    this.minValue = undefined;
    this.maxValue = undefined;
  }

  integer() {
    this.integerValue = true;
    return this;
  }

  min(value) {
    this.minValue = value;
    return this;
  }

  max(value) {
    this.maxValue = value;
    return this;
  }

  parse(value, path) {
    const missing = this.missing(value, path);
    if (missing) return missing;
    if (typeof value !== "number" || Number.isNaN(value)) return fail(path, "number_expected");
    if (this.integerValue && !Number.isInteger(value)) return fail(path, "integer_expected");
    if (this.minValue !== undefined && value < this.minValue) return fail(path, "too_small");
    if (this.maxValue !== undefined && value > this.maxValue) return fail(path, "too_large");
    return { ok: true, value };
  }

  toOpenApi() {
    const schema = { type: this.integerValue ? "integer" : "number" };
    if (this.minValue !== undefined) schema.minimum = this.minValue;
    if (this.maxValue !== undefined) schema.maximum = this.maxValue;
    return this.applyOpenApi(schema);
  }
}

class BooleanSchema extends BaseSchema {
  constructor() {
    super();
    this.kind = "boolean";
  }

  parse(value, path) {
    const missing = this.missing(value, path);
    if (missing) return missing;
    if (typeof value !== "boolean") return fail(path, "boolean_expected");
    return { ok: true, value };
  }

  toOpenApi() {
    return this.applyOpenApi({ type: "boolean" });
  }
}

class ArraySchema extends BaseSchema {
  constructor(itemSchema) {
    super();
    this.kind = "array";
    this.itemSchema = itemSchema;
  }

  parse(value, path) {
    const missing = this.missing(value, path);
    if (missing) return missing;
    if (!Array.isArray(value)) return fail(path, "array_expected");
    const output = [];
    const errors = [];
    value.forEach((item, index) => {
      const result = validateSchema(this.itemSchema, item);
      if (result.ok) output.push(result.value);
      else errors.push(...result.errors.map((error) => ({ ...error, path: `${path}[${index}]${error.path.slice(1)}` })));
    });
    return errors.length ? { ok: false, errors } : { ok: true, value: output };
  }

  toOpenApi() {
    return this.applyOpenApi({ type: "array", items: toOpenApi(this.itemSchema) });
  }
}

class ObjectSchema extends BaseSchema {
  constructor(shape, options = {}) {
    super();
    this.kind = "object";
    this.requiredValue = options.required !== false;
    this.shape = shape;
    this.stripUnknown = options.stripUnknown !== false;
  }

  parse(value, path) {
    const missing = this.missing(value, path);
    if (missing) return missing;
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail(path, "object_expected");
    const output = this.stripUnknown ? {} : { ...value };
    const errors = [];
    for (const [name, schema] of Object.entries(this.shape)) {
      const result = validateSchema(schema, value[name]);
      if (result.ok) {
        if (result.value !== undefined) output[name] = result.value;
      } else {
        errors.push(...result.errors.map((error) => ({ ...error, path: `${path}.${name}${error.path.slice(1)}` })));
      }
    }
    return errors.length ? { ok: false, errors } : { ok: true, value: output };
  }

  toOpenApi() {
    const properties = {};
    const required = [];
    for (const [name, schema] of Object.entries(this.shape)) {
      properties[name] = toOpenApi(schema);
      if (schema.requiredValue) required.push(name);
    }
    const result = { type: "object", properties };
    if (required.length) result.required = required;
    return this.applyOpenApi(result);
  }
}

function toOpenApi(schema) {
  return schema && typeof schema.toOpenApi === "function" ? schema.toOpenApi() : {};
}

function fail(path, code) {
  return { ok: false, errors: [{ path, code }] };
}
