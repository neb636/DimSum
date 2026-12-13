import { net } from "electron";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { readPublishedList, readRates, requestCost, type PricedRequest, type PriceList } from "./model-price-list";
import { BUNDLED_PRICES, BUNDLED_PRICES_AT } from "./model-price-snapshot";

const LIST_URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const KEEP_MS = 24 * 60 * 60_000;
const RETRY_MS = 60 * 60_000;
const TIMEOUT_MS = 30_000;
const MAX_LIST_CHARS = 64 * 1024 * 1024;
/** QA only: a file read in place of the network, with the bundled prices counting as old. */
const QA_LIST = process.env.WORKBENCH_MODEL_PRICES;

/**
 * Published model prices: LiteLLM's public list, downloaded at most once a day and only once something needs a price,
 * over the copy that came with the app. The download is a plain GET that says nothing about the person or their work,
 * and happens only while the person allows it (Settings ▸ General ▸ Session usage).
 */
export class ModelPrices {
  private list: PriceList = BUNDLED_PRICES;
  /** When the prices in use were published, as far as known (Unix ms). */
  private at = QA_LIST ? 0 : BUNDLED_PRICES_AT;
  private allowed = false;
  private retryAt = 0;
  private loading?: Promise<void>;
  private downloading?: Promise<boolean>;

  constructor(private readonly file: () => string) {}

  /** Off until the window has read the person's settings. */
  allowDownloads(allowed: boolean): void { this.allowed = allowed; }

  get pricesAt(): number { return this.at; }

  cost(request: PricedRequest): number | undefined { return requestCost(this.list, request); }

  /** Reads the last downloaded list, once. */
  load(): Promise<void> {
    this.loading ??= readFile(this.file(), "utf8").then((text) => {
      const saved = JSON.parse(text) as { fetchedAt?: unknown; models?: unknown };
      // An app update can bring a newer list than the last download.
      if (typeof saved.fetchedAt === "number" && saved.fetchedAt > this.at && saved.fetchedAt <= Date.now()) this.use(readRates(saved.models), saved.fetchedAt);
    }).catch(() => undefined);
    return this.loading;
  }

  /** Downloads the list when the one in use is a day old and the person allows it. True when the prices changed. */
  refresh(): Promise<boolean> {
    if (this.downloading) return this.downloading;
    const now = Date.now();
    if (!this.allowed || now - this.at < KEEP_MS || now < this.retryAt) return Promise.resolve(false);
    this.retryAt = now + RETRY_MS;
    this.downloading = this.download().then(() => true, () => false).finally(() => { this.downloading = undefined; });
    return this.downloading;
  }

  private async download(): Promise<void> {
    const models = readPublishedList(JSON.parse(await publishedList()));
    if (!Object.keys(models).length) throw new Error("No prices in the list.");
    const fetchedAt = Date.now();
    this.use(models, fetchedAt);
    const file = this.file();
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ fetchedAt, models }), { mode: 0o600 }).then(() => rename(temporary, file)).catch(() => undefined);
  }

  /** A model the new list no longer has keeps its bundled price. */
  private use(models: PriceList, at: number): void {
    this.list = { ...BUNDLED_PRICES, ...models };
    this.at = at;
  }
}

async function publishedList(): Promise<string> {
  if (QA_LIST) return readFile(QA_LIST, "utf8");
  const response = await net.fetch(LIST_URL, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`The price list answered ${response.status}.`);
  const text = await response.text();
  if (text.length > MAX_LIST_CHARS) throw new Error("The price list is too large.");
  return text;
}
