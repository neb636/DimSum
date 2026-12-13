/**
 * Model prices in the format of LiteLLM's public list (github.com/BerriAI/litellm): US dollars per token, in fields
 * named after what they price, such as `output_cost_per_token_above_272k_tokens_priority`. Pure, so the script that
 * refreshes the bundled list (`scripts/update-model-prices.mjs`) reads the list as the app does.
 */
export type ModelRates = Record<string, number>;
export type PriceList = Record<string, ModelRates>;

/** One model request: `input` counts everything sent, what came from or went into the cache included. */
export interface PricedRequest {
  model: string;
  /** The service tier asked for: "default" for the standard one. */
  tier: string;
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
}

const RATE = /^(?:input_cost_per_token|output_cost_per_token|cache_read_input_token_cost|cache_creation_input_token_cost)(?:_above_\d+k_tokens)?(?:_(?:priority|flex|ultrafast))?$/;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Keeps the fields that are token prices, and the models that have any. */
export function readRates(models: unknown): PriceList {
  const list: PriceList = Object.create(null) as PriceList;
  if (!isObject(models)) return list;
  for (const [id, fields] of Object.entries(models)) {
    if (!isObject(fields)) continue;
    const rates = Object.entries(fields).filter((field): field is [string, number] => RATE.test(field[0]) && typeof field[1] === "number" && Number.isFinite(field[1]) && field[1] >= 0);
    if (rates.length) list[id] = Object.fromEntries(rates);
  }
  return list;
}

/** OpenAI's own text models from LiteLLM's whole list: the only ones DimSum prices itself. */
export function readPublishedList(published: unknown): PriceList {
  if (!isObject(published)) return {};
  return readRates(Object.fromEntries(Object.entries(published).filter(([id, fields]) => /^gpt-(?:[5-9]|\d\d)/.test(id)
    && isObject(fields) && fields.litellm_provider === "openai" && (fields.mode === "chat" || fields.mode === "responses"))));
}

/** What a request costs in US dollars; undefined when the list lacks any price it needs, never a guess. */
export function requestCost(list: PriceList, request: PricedRequest): number | undefined {
  const rates = list[request.model];
  if (!rates) return undefined;
  // A request with a long prompt is billed whole at the rates of the highest threshold it passes.
  const passed = Object.keys(rates).flatMap((key) => {
    const thousands = Number(/^input_cost_per_token_above_(\d+)k_tokens$/.exec(key)?.[1]);
    return request.input > thousands * 1000 ? [thousands] : [];
  });
  const suffix = (passed.length ? `_above_${Math.max(...passed)}k_tokens` : "") + (request.tier === "default" ? "" : `_${request.tier}`);
  let cost = 0;
  for (const [tokens, field] of [
    [request.input - request.cachedInput - request.cacheWrite, "input_cost_per_token"],
    [request.cachedInput, "cache_read_input_token_cost"],
    [request.cacheWrite, "cache_creation_input_token_cost"],
    [request.output, "output_cost_per_token"],
  ] as const) {
    if (tokens <= 0) continue;
    const rate = rates[field + suffix];
    if (rate === undefined) return undefined;
    cost += tokens * rate;
  }
  return cost;
}
