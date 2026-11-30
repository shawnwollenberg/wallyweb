import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { HTTPFacilitatorClient, type FacilitatorClient } from "@x402/core/server";
import type { RoutesConfig } from "@x402/core/server";
import type { Network, SupportedResponse } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import type { RequestHandler, Response } from "express";
import { createCompassCdpFacilitatorClient } from "./cdp-facilitator.js";
import { config } from "./config.js";
import { COMPASS_RESOURCE_TAGS, COMPASS_SERVICE_NAME } from "./discovery.js";
import { recommendExample, recommendInputSchema, recommendOutputSchema, recommendRouteDescription } from "./schemas.js";
import {
  FACILITATOR_RETRY_AFTER_SECONDS,
  PAID_FACILITATOR_TIMEOUT_MS,
  ResilientFacilitator,
  SUPPORTED_REFRESH_TIMEOUT_MS
} from "./supported-cache.js";

const price = config.x402PriceUsd;
const description = recommendRouteDescription(price);

export const paymentRouteConfig = {
  "GET /v1/x402/recommend": {
    accepts: {
      scheme: "exact" as const,
      price: `$${price}`,
      network: config.x402Network as Network,
      payTo: config.payTo ?? "0x0000000000000000000000000000000000000000",
      maxTimeoutSeconds: 120
    },
    resource: `${config.publicBaseUrl}/v1/x402/recommend`,
    description,
    mimeType: "application/json" as const,
    serviceName: COMPASS_SERVICE_NAME,
    tags: [...COMPASS_RESOURCE_TAGS],
    extensions: {
      ...declareDiscoveryExtension({
        input: {
          q: "wallet portfolio on Base",
          maxPrice: "0.02",
          network: "eip155:8453",
          asset: "usdc",
          limit: 5
        },
        inputSchema: recommendInputSchema,
        output: {
          example: recommendExample,
          schema: recommendOutputSchema
        }
      })
    }
  }
} satisfies RoutesConfig;

export type CompassPaymentOptions = {
  facilitator?: FacilitatorClient;
};

export function createPaymentMiddleware(facilitator?: FacilitatorClient): RequestHandler | null {
  if (config.x402DevBypass) return null;
  if (!config.payTo) {
    throw new Error("MY_WALLET_ADDRESS is required when X402_DEV_BYPASS is false");
  }

  const client = facilitator ?? createFacilitatorClient();
  const resourceServer = new x402ResourceServer(client)
    .register(config.x402Network as Network, new ExactEvmScheme())
    .registerExtension(bazaarResourceServerExtension);

  return rewriteFacilitatorOutage(
    paymentMiddleware(paymentRouteConfig, resourceServer, {
      appName: "x402 Compass",
      testnet: config.x402Network !== "eip155:8453"
    })
  );
}

function createFacilitatorClient() {
  const network = config.x402Network as Network;
  if (!process.env.NODE_TEST_CONTEXT && !config.usesCdpFacilitator) {
    console.warn(
      `x402 Compass facilitator ${config.x402FacilitatorUrl} is not the Coinbase CDP facilitator. ` +
        "Settlements on this URL are not indexed in the x402 Bazaar."
    );
  }
  const inner = createInnerFacilitator(PAID_FACILITATOR_TIMEOUT_MS);
  const supported = createInnerFacilitator(SUPPORTED_REFRESH_TIMEOUT_MS);
  return new ResilientFacilitator(inner, () => supported.getSupported(), network);
}

function createInnerFacilitator(timeoutMs: number) {
  if (process.env.NODE_TEST_CONTEXT) return new StaticTestFacilitator();

  if (config.usesCdpFacilitator) {
    return createCompassCdpFacilitatorClient({
      apiKeyId: config.cdpApiKeyId,
      apiKeySecret: config.cdpApiKeySecret,
      baseUrl: config.x402FacilitatorUrl,
      timeoutMs
    });
  }

  return new HTTPFacilitatorClient({ url: config.x402FacilitatorUrl, timeoutMs });
}

/**
 * `@x402/express` turns a facilitator timeout into 502 `{ error: message }`
 * inside the payment middleware, before Compass's error handler runs.
 * Paid verify/settle still call the facilitator, but a timeout becomes 503.
 */
function rewriteFacilitatorOutage(handler: RequestHandler): RequestHandler {
  return (req, res, next) => {
    const sendJson = res.json.bind(res);
    res.json = ((body?: unknown) => {
      if (res.statusCode === 502 && isFacilitatorOutage(body)) {
        res.status(503);
        res.setHeader("Retry-After", String(FACILITATOR_RETRY_AFTER_SECONDS));
        return sendJson({
          error: "Payment facilitator unavailable",
          message: "x402 Compass could not reach the Coinbase CDP x402 facilitator. Retry shortly.",
          code: "facilitator_unavailable"
        });
      }
      return sendJson(body);
    }) as Response["json"];
    return handler(req, res, next);
  };
}

function isFacilitatorOutage(body: unknown) {
  if (!body || typeof body !== "object") return false;
  const error = (body as { error?: unknown }).error;
  return typeof error === "string" && /facilitator/i.test(error);
}

class StaticTestFacilitator extends HTTPFacilitatorClient {
  constructor() {
    super({ url: config.x402FacilitatorUrl });
  }

  override getSupported(): Promise<SupportedResponse> {
    return Promise.resolve({
      kinds: [
        {
          x402Version: 2,
          scheme: "exact",
          network: config.x402Network as Network
        }
      ],
      extensions: [],
      signers: {}
    });
  }
}
