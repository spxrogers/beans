// Shared constants for the Refried Index data files. Pure data, no logic,
// so the server, the PR check and the data build all agree.

export const CATS = Object.freeze(["flavor", "seasoning", "texture", "finish", "doctor"]);

export const DEFAULT_WEIGHTS = Object.freeze({ flavor: 3, seasoning: 2, texture: 2, finish: 2, doctor: 1 });

export const OWNER_LOGIN = "spxrogers";

export const CAN_ID_RE = /^[a-z0-9-]{1,48}$/;
export const LOGIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,38})$/;
export const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const LIMITS = Object.freeze({
  notes: 500,
  linesPerPr: 20,
  cansPerPr: 5,
  accountAgeDays: 7,
  futureMs: 300000,
  pastMs: 604800000,
});

const num = Object.freeze({ type: "number" });

// Rule per can-file field. `required` fields must be present.
export const CAN_FIELDS = Object.freeze({
  id: Object.freeze({ type: "id", required: true }),
  brand: Object.freeze({ type: "string", max: 60, required: true }),
  product: Object.freeze({ type: "string", max: 100, required: true }),
  beanType: Object.freeze({ type: "enum", values: Object.freeze(["", "Pinto", "Black", "Mixed", "Other"]) }),
  fatType: Object.freeze({ type: "enum", values: Object.freeze(["", "Lard", "Vegetable oil", "None", "Other"]) }),
  sodium: num,
  serving: num,
  ingredients: num,
  netWt: num,
  price: num,
  store: Object.freeze({ type: "string", max: 60 }),
  addedBy: Object.freeze({ type: "login", required: true }),
  addedAt: Object.freeze({ type: "ts", required: true }),
});
