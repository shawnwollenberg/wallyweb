import type { Request } from "express";
import { config } from "./config.js";
import { BASE_MAINNET, BASE_USDC_ADDRESS, SERVICE_VERSION } from "./constants.js";
import { usdToAtomic } from "./money.js";
import { recommendRouteDescription } from "./schemas.js";

export const COMPASS_SERVICE_NAME = "x402 Compass";

/** x402 resource.tags allows five printable-ASCII entries. */
export const COMPASS_RESOURCE_TAGS = ["x402", "discovery", "api-search", "bazaar", "agent-tools"] as const;

export const COMPASS_PAY_TO = "0xA7c82E9775A9594c673E3Fde8a42D3D17dE2B957";

const RECOMMEND_PATH = "/v1/x402/recommend";

const FREE_OPENAPI_ROUTES = [
  { path: "/", summary: "HTML homepage, or JSON when Accept is application/json." },
  { path: "/health", summary: "Liveness check." },
  { path: "/status", summary: "Facilitator, price, and catalog status." },
  { path: "/llms.txt", summary: "Short agent guide." },
  { path: "/llms-full.txt", summary: "Full agent guide." },
  { path: "/openapi.json", summary: "This OpenAPI document." },
  { path: "/.well-known/x402", summary: "x402 v2 discovery document." },
  { path: "/.well-known/x402.json", summary: "x402 v2 discovery document." },
  { path: "/.well-known/402index-verify.txt", summary: "402index.io domain verification." },
  { path: "/favicon.ico", summary: "Site icon." }
] as const;
const discoveredAt = new Date().toISOString();

export function prefersJson(accept: string | undefined) {
  if (!accept) return false;
  const jsonQ = mediaQuality(accept, "application/json");
  const htmlQ = mediaQuality(accept, "text/html");
  if (jsonQ === 0 && htmlQ === 0) return false;
  if (jsonQ !== htmlQ) return jsonQ > htmlQ;
  return firstSpecific(accept) === "application/json";
}

export function buildHomeJson() {
  const base = config.publicBaseUrl;
  return {
    ok: true,
    name: COMPASS_SERVICE_NAME,
    version: SERVICE_VERSION,
    description: recommendRouteDescription(config.x402PriceUsd),
    priceUsd: config.x402PriceUsd,
    network: config.x402Network,
    status: `${base}/status`,
    recommend: exampleRecommendUrl(),
    docs: {
      llms: `${base}/llms.txt`,
      llmsFull: `${base}/llms-full.txt`,
      openapi: `${base}/openapi.json`,
      x402: `${base}/.well-known/x402.json`,
      x402Alias: `${base}/.well-known/x402`
    }
  };
}

export function buildHomeHtml() {
  const base = config.publicBaseUrl;
  const example = exampleRecommendUrl();
  const price = `$${config.x402PriceUsd}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>x402 Compass</title>
  <link rel="icon" href="/favicon.ico" type="image/x-icon">
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; font-family: Georgia, "Iowan Old Style", serif; background: #0d1724; color: #e7eef8; }
    main { max-width: 42rem; margin: 0 auto; padding: 3rem 1.25rem 4rem; }
    h1 { font-size: 2.4rem; line-height: 1.1; margin: 0 0 0.75rem; }
    p, li { font-family: "Avenir Next", "Segoe UI", sans-serif; line-height: 1.5; }
    a { color: #7ee0d2; }
    .price { display: inline-block; margin: 0.5rem 0 1.25rem; padding: 0.35rem 0.7rem; border-radius: 999px; background: #143044; color: #9cf0e4; font-family: "Avenir Next", "Segoe UI", sans-serif; }
    pre { overflow: auto; padding: 0.9rem 1rem; border-radius: 8px; background: #09131e; color: #d5e4f7; font-size: 0.92rem; }
    ul { padding-left: 1.2rem; }
  </style>
</head>
<body>
  <main>
    <h1>x402 Compass</h1>
    <p>Use Compass when an agent needs to find and choose the best x402 paid API for a task. It ranks Coinbase Bazaar services by fit, price, and usage, and flags suspicious listings.</p>
    <p class="price">${escapeHtml(price)} USDC per call on Base (${escapeHtml(config.x402Network)})</p>
    <h2>Example call</h2>
    <pre>curl -i "${escapeHtml(example)}"</pre>
    <p>An unpaid call returns HTTP 402 with a payment-required header. Send the same URL again with the payment signature to get the ranked list.</p>
    <h2>Agent docs</h2>
    <ul>
      <li><a href="${escapeHtml(base)}/llms.txt">llms.txt</a></li>
      <li><a href="${escapeHtml(base)}/llms-full.txt">llms-full.txt</a></li>
      <li><a href="${escapeHtml(base)}/openapi.json">openapi.json</a></li>
      <li><a href="${escapeHtml(base)}/.well-known/x402.json">/.well-known/x402.json</a></li>
      <li><a href="${escapeHtml(base)}/status">status</a></li>
    </ul>
  </main>
</body>
</html>
`;
}

export function buildLlmsTxt() {
  const base = config.publicBaseUrl;
  const price = `$${config.x402PriceUsd}`;
  return `# x402 Compass

> Use when an agent needs to find and choose the best x402 paid API for a task.

x402 Compass ranks Coinbase Bazaar services by fit, price, and usage, and flags suspicious listings. ${price} USDC per call on Base (${config.x402Network}), exact scheme, settled through the Coinbase CDP facilitator.

## Docs

- [Full guide](${base}/llms-full.txt): Query, response fields, and payment flow.
- [OpenAPI](${base}/openapi.json): OpenAPI 3.1 description of the paid route.
- [x402 discovery](${base}/.well-known/x402.json): v2 discovery document for the paid resource.
- [x402 discovery alias](${base}/.well-known/x402): Same document.
- [Status](${base}/status): Facilitator, price, and catalog cache.

## Paid endpoint

- \`GET ${RECOMMEND_PATH}\`: ${price} USDC. Required query \`q\` is the task, for example "wallet portfolio on Base" or "token price". Optional \`maxPrice\`, \`network\`, \`asset\`, and \`limit\`.
- The bare resource URL, with no query, returns HTTP 402 so the Bazaar can index it.
- An unpaid request that includes \`q\` also returns HTTP 402. Retry with the \`payment-signature\` header.
- A \`payment-signature\` or \`x-payment\` header with a missing or invalid \`q\` returns HTTP 400 and is not settled.

## Example

\`\`\`bash
curl -i "${exampleRecommendUrl()}"
\`\`\`
`;
}

export function buildLlmsFullTxt() {
  const price = `$${config.x402PriceUsd}`;
  return `${buildLlmsTxt()}
## What the paid response contains

Each recommendation includes \`url\`, \`method\`, \`price\`, \`network\`, \`asset\`, \`description\`, \`qualityScore\` from 0 to 100, and \`reasons\`. \`signals\` names the checks that fired.

Compass reads the Coinbase Bazaar catalog (\`GET https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources\`) and ranks matches for \`q\`. It uses facilitator quality fields (30-day calls, unique payers, last call) and recent Base USDC transfers to the listing's \`payTo\`. Listings with concentrated payers, self-paid activity, short bursts of identical payments, or no recent calls rank lower. The catalog snapshot refreshes about once an hour.

## Filters

- \`q\`: required task or capability, 1-200 characters.
- \`maxPrice\`: optional maximum USDC price in decimal dollars.
- \`network\`: optional CAIP-2 network. \`base\` is an alias for \`${BASE_MAINNET}\`.
- \`asset\`: optional \`usdc\` or a token contract address.
- \`limit\`: optional result count, 1-20. Default 8.

## Payment

- Price: ${price} USDC (${usdToAtomic(config.x402PriceUsd)?.toString() ?? "5000"} atomic units).
- Network: ${config.x402Network}.
- Scheme: exact.
- Asset: USDC (${BASE_USDC_ADDRESS}).
- payTo: ${payTo()}.
- Unpaid discovery documents (\`/\`, \`/llms.txt\`, \`/llms-full.txt\`, \`/openapi.json\`, \`/.well-known/x402\`, \`/.well-known/x402.json\`, \`/status\`, \`/health\`) do not require payment.
- Send \`Accept: application/json\` to \`/\` for the machine-readable homepage. Browsers receive HTML.
`;
}

export function buildOpenApiDocument() {
  const price = `$${config.x402PriceUsd}`;
  return {
    openapi: "3.1.0",
    info: {
      title: COMPASS_SERVICE_NAME,
      version: SERVICE_VERSION,
      description: recommendRouteDescription(config.x402PriceUsd),
      contact: {
        name: "wallyweb",
        url: "https://wallyweb.com",
        email: "shawn@wallyweb.com"
      }
    },
    servers: [{ url: config.publicBaseUrl }],
    paths: {
      ...Object.fromEntries(FREE_OPENAPI_ROUTES.map(route => [route.path, { get: freeOperation(route.summary) }])),
      [RECOMMEND_PATH]: {
        get: {
          operationId: "recommendX402Services",
          summary: "Rank x402 services for a task",
          description: recommendRouteDescription(config.x402PriceUsd),
          "x-payment-info": {
            protocol: "x402",
            scheme: "exact",
            price,
            asset: "USDC",
            network: BASE_MAINNET,
            payTo: payTo(),
            amount: usdToAtomic(config.x402PriceUsd)?.toString() ?? "5000"
          },
          parameters: [
            {
              name: "q",
              in: "query",
              required: true,
              description: "Task or capability, such as wallet portfolio on Base.",
              schema: { type: "string", minLength: 1, maxLength: 200 }
            },
            {
              name: "maxPrice",
              in: "query",
              required: false,
              description: "Maximum USDC price in decimal dollars.",
              schema: { type: "string" }
            },
            {
              name: "network",
              in: "query",
              required: false,
              description: "CAIP-2 network. base is an alias for eip155:8453.",
              schema: { type: "string" }
            },
            {
              name: "asset",
              in: "query",
              required: false,
              description: "usdc or a token contract address.",
              schema: { type: "string" }
            },
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Maximum recommendations, 1-20.",
              schema: { type: "integer", minimum: 1, maximum: 20, default: 8 }
            }
          ],
          responses: {
            "200": { description: "Ranked Bazaar services after a settled x402 payment." },
            "400": { description: "Invalid query, or a payment header with a missing or invalid q. Not settled." },
            "402": {
              description: "Payment required. The bare resource URL also returns 402.",
              headers: {
                "payment-required": {
                  description: "Base64url-encoded x402 v2 payment requirements.",
                  schema: { type: "string" }
                }
              }
            }
          }
        }
      }
    }
  };
}

export function buildX402DiscoveryDocument(extensions?: Record<string, unknown>) {
  const atomic = usdToAtomic(config.x402PriceUsd);
  return {
    x402Version: 2,
    resources: [
      {
        resource: `${config.publicBaseUrl}${RECOMMEND_PATH}`,
        type: "http",
        x402Version: 2,
        method: "GET",
        description: recommendRouteDescription(config.x402PriceUsd),
        mimeType: "application/json",
        serviceName: COMPASS_SERVICE_NAME,
        tags: [...COMPASS_RESOURCE_TAGS],
        accepts: [
          {
            scheme: "exact",
            network: config.x402Network,
            amount: atomic?.toString() ?? "5000",
            asset: BASE_USDC_ADDRESS,
            payTo: payTo(),
            maxTimeoutSeconds: 120,
            extra: {
              name: "USDC",
              version: "2"
            }
          }
        ],
        lastUpdated: discoveredAt,
        extensions: extensions ?? {}
      }
    ]
  };
}

export function acceptHeader(req: Request) {
  return req.get("accept") ?? undefined;
}

function freeOperation(summary: string) {
  return {
    summary,
    security: [] as const,
    responses: {
      "200": { description: "Free response. No x402 payment." }
    }
  };
}

export function compassFavicon() {
  const size = 16;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = ((size - 1 - y) * size + x) * 4;
      const [blue, green, red, alpha] = faviconPixel(x, y);
      pixels[offset] = blue;
      pixels[offset + 1] = green;
      pixels[offset + 2] = red;
      pixels[offset + 3] = alpha;
    }
  }
  const andMask = Buffer.alloc(size * 4);
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const image = Buffer.concat([header, pixels, andMask]);
  const file = Buffer.alloc(22);
  file.writeUInt16LE(0, 0);
  file.writeUInt16LE(1, 2);
  file.writeUInt16LE(1, 4);
  file[6] = size;
  file[7] = size;
  file.writeUInt16LE(1, 10);
  file.writeUInt16LE(32, 12);
  file.writeUInt32LE(image.length, 14);
  file.writeUInt32LE(22, 18);
  return Buffer.concat([file, image]);
}

function faviconPixel(x: number, y: number): [number, number, number, number] {
  const dx = x - 7.5;
  const dy = y - 7.5;
  const distance = Math.hypot(dx, dy);
  const navy: [number, number, number, number] = [0x24, 0x17, 0x0d, 0xff];
  const teal: [number, number, number, number] = [0xd2, 0xe0, 0x7e, 0xff];
  if (distance > 7.2) return [0x00, 0x00, 0x00, 0x00];
  if (distance >= 5.2) return teal;
  if (Math.abs(dx) <= 0.8 && dy >= -4.6 && dy <= 4.6) return dy < 0 ? teal : [0xf0, 0xe4, 0xd5, 0xff];
  if (Math.abs(dy) <= 0.8 && Math.abs(dx) <= 4.6) return navy;
  return navy;
}

function payTo() {
  return config.payTo ?? COMPASS_PAY_TO;
}

function exampleRecommendUrl() {
  return `${config.publicBaseUrl}${RECOMMEND_PATH}?q=wallet%20portfolio%20on%20Base`;
}

function mediaQuality(accept: string, type: string) {
  let quality = 0;
  for (const part of accept.split(",")) {
    const [rawType, ...params] = part.trim().split(";");
    if (rawType?.trim().toLowerCase() !== type) continue;
    const qParam = params.map(param => param.trim()).find(param => param.toLowerCase().startsWith("q="));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    if (Number.isFinite(q)) quality = Math.max(quality, q);
  }
  return quality;
}

function firstSpecific(accept: string) {
  for (const part of accept.split(",")) {
    const name = part.split(";")[0]?.trim().toLowerCase();
    if (name === "application/json" || name === "text/html") return name;
  }
  return undefined;
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
