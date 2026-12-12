import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.js";
import { COMPASS_RESOURCE_TAGS, COMPASS_SERVICE_NAME } from "../src/discovery.js";
import { BAZAAR_DESCRIPTION_MAX, CDP_RESOURCE_DESCRIPTION_MAX, recommendRouteDescription } from "../src/schemas.js";

let server: Server;
let baseUrl: string;

before(async () => {
  server = createApp().listen(0);
  await new Promise<void>(resolve => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
});

describe("x402 Compass HTTP", () => {
  it("reports the CDP facilitator and the $0.005 price", async () => {
    const response = await fetch(`${baseUrl}/status`);
    const body = (await response.json()) as {
      payment?: {
        facilitator?: string;
        facilitatorUrl?: string;
        network?: string;
        bazaarEligible?: boolean;
        cdpAuthConfigured?: boolean;
        pricesUsd?: { recommend?: string };
      };
      signals?: { real?: string[]; heuristic?: string[] };
      catalog?: { loaded?: boolean };
    };
    assert.equal(response.status, 200);
    assert.equal(body.payment?.facilitator, "coinbase-cdp");
    assert.equal(body.payment?.facilitatorUrl, "https://api.cdp.coinbase.com/platform/v2/x402");
    assert.equal(body.payment?.network, "eip155:8453");
    assert.equal(body.payment?.bazaarEligible, true);
    assert.equal(body.payment?.cdpAuthConfigured, true);
    assert.equal(body.payment?.pricesUsd?.recommend, "0.005");
    assert.equal(body.catalog?.loaded, false);
    assert.ok((body.signals?.real?.length ?? 0) >= 3);
    assert.match(body.signals?.heuristic?.join(" ") ?? "", /x402scan is not called/);
  });

  it("challenges a valid recommend call for 5000 atomic USDC with Bazaar metadata", async () => {
    const response = await fetch(`${baseUrl}/v1/x402/recommend?q=wallet%20portfolio%20on%20Base&network=base&maxPrice=0.02`);
    assert.equal(response.status, 402);
    const header = response.headers.get("payment-required") || response.headers.get("x-payment-required");
    assert.ok(header, `missing payment header: ${[...response.headers.keys()].join(",")}`);
    const challenge = JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as {
      accepts?: Array<{ amount?: string; network?: string; scheme?: string }>;
      resource?: { url?: string; description?: string; serviceName?: string; tags?: string[] };
      extensions?: { bazaar?: { info?: { input?: { method?: string } } } };
    };
    assert.equal(challenge.accepts?.[0]?.amount, "5000");
    assert.equal(challenge.accepts?.[0]?.network, "eip155:8453");
    assert.equal(challenge.accepts?.[0]?.scheme, "exact");
    assert.equal(challenge.resource?.url, "https://compass.wallyweb.com/v1/x402/recommend");
    const description = challenge.resource?.description ?? "";
    assert.equal(description, recommendRouteDescription("0.005"));
    assert.ok(description.startsWith("Use when an agent needs to find and choose the best x402 paid API for a task"));
    assert.match(description, /\$0\.005/);
    assert.ok(description.length < BAZAAR_DESCRIPTION_MAX);
    assert.ok(
      description.length <= CDP_RESOURCE_DESCRIPTION_MAX,
      `payment payload resource.description is ${description.length} characters; CDP accepts 500 and rejects 501`
    );
    assert.equal(challenge.resource?.serviceName, COMPASS_SERVICE_NAME);
    assert.deepEqual(challenge.resource?.tags, [...COMPASS_RESOURCE_TAGS]);
    assert.ok(challenge.extensions?.bazaar);
  });

  it("returns 402 for the bare resource URL CDP indexes", async () => {
    const response = await fetch(`${baseUrl}/v1/x402/recommend`);
    assert.equal(response.status, 402);
    const challenge = readPaymentChallenge(response);
    assert.equal(challenge.resource?.url, "https://compass.wallyweb.com/v1/x402/recommend");
    assert.ok(challenge.extensions?.bazaar);
    assert.equal(challenge.accepts?.[0]?.scheme, "exact");
  });

  it("returns 402 for an unpaid query", async () => {
    const response = await fetch(`${baseUrl}/v1/x402/recommend?q=wallet`);
    assert.equal(response.status, 402);
    const challenge = readPaymentChallenge(response);
    assert.equal(challenge.resource?.url, "https://compass.wallyweb.com/v1/x402/recommend");
    assert.ok(challenge.extensions?.bazaar);
  });

  it("rejects a payment attempt that omits q before settlement", async () => {
    for (const header of ["payment-signature", "x-payment"]) {
      const response = await fetch(`${baseUrl}/v1/x402/recommend`, {
        headers: { [header]: "not-a-payment" }
      });
      assert.equal(response.status, 400, header);
      const body = (await response.json()) as { code?: string };
      assert.equal(body.code, "invalid_request");
      assert.equal(response.headers.get("payment-required"), null);
    }
  });

  it("rejects an invalid recommend query before payment", async () => {
    const badPrice = await fetch(`${baseUrl}/v1/x402/recommend?q=price&maxPrice=free`);
    assert.equal(badPrice.status, 400);

    const emptyQuery = await fetch(`${baseUrl}/v1/x402/recommend?q=`);
    assert.equal(emptyQuery.status, 400);

    const invalidAndMissing = await fetch(`${baseUrl}/v1/x402/recommend?maxPrice=free`);
    assert.equal(invalidAndMissing.status, 400);

    const paidInvalid = await fetch(`${baseUrl}/v1/x402/recommend?q=price&maxPrice=free`, {
      headers: { "payment-signature": "not-a-payment" }
    });
    assert.equal(paidInvalid.status, 400);
  });

  it("returns JSON for unknown routes, the wrong method, and invalid JSON", async () => {
    const missing = await fetch(`${baseUrl}/does-not-exist`);
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { code?: string }).code, "not_found");

    const wrongMethod = await fetch(`${baseUrl}/v1/x402/recommend`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(wrongMethod.status, 405);
    assert.equal(((await wrongMethod.json()) as { code?: string }).code, "method_not_allowed");

    const invalid = await fetch(`${baseUrl}/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not-json"
    });
    assert.equal(invalid.status, 400);
    assert.equal(((await invalid.json()) as { code?: string }).code, "invalid_json");
  });

  it("answers HEAD without a query", async () => {
    const response = await fetch(`${baseUrl}/v1/x402/recommend`, { method: "HEAD" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-compass-required-parameter"), "q");
  });

  it("serves HTML to browsers and JSON when Accept is application/json", async () => {
    const html = await fetch(`${baseUrl}/`, { headers: { accept: "text/html" } });
    assert.equal(html.status, 200);
    assert.match(html.headers.get("content-type") ?? "", /text\/html/);
    const page = await html.text();
    assert.match(page, /x402 Compass/);
    assert.match(page, /\$0\.005/);
    assert.match(page, /wallet%20portfolio%20on%20Base/);
    assert.match(page, /href="https:\/\/compass\.wallyweb\.com\/llms\.txt"/);
    assert.match(page, /href="https:\/\/compass\.wallyweb\.com\/llms-full\.txt"/);
    assert.match(page, /href="https:\/\/compass\.wallyweb\.com\/openapi\.json"/);
    assert.match(page, /href="https:\/\/compass\.wallyweb\.com\/\.well-known\/x402\.json"/);

    const json = await fetch(`${baseUrl}/`, { headers: { accept: "application/json" } });
    assert.equal(json.status, 200);
    assert.match(json.headers.get("content-type") ?? "", /application\/json/);
    const body = (await json.json()) as {
      description?: string;
      priceUsd?: string;
      docs?: { llms?: string; openapi?: string; x402?: string };
    };
    assert.equal(body.priceUsd, "0.005");
    assert.match(body.description ?? "", /^Use when an agent needs to find and choose the best x402 paid API for a task/);
    assert.equal(body.docs?.llms, "https://compass.wallyweb.com/llms.txt");
    assert.equal(body.docs?.openapi, "https://compass.wallyweb.com/openapi.json");
    assert.equal(body.docs?.x402, "https://compass.wallyweb.com/.well-known/x402.json");
  });

  it("serves llms.txt and llms-full.txt as plain text", async () => {
    const brief = await fetch(`${baseUrl}/llms.txt`);
    assert.equal(brief.status, 200);
    assert.match(brief.headers.get("content-type") ?? "", /text\/plain/);
    const briefText = await brief.text();
    assert.match(briefText, /^# x402 Compass/);
    assert.match(briefText, /\$0\.005/);
    assert.match(briefText, /\/openapi\.json/);
    assert.match(briefText, /\/\.well-known\/x402\.json/);

    const full = await fetch(`${baseUrl}/llms-full.txt`);
    assert.equal(full.status, 200);
    assert.match(full.headers.get("content-type") ?? "", /text\/plain/);
    const fullText = await full.text();
    assert.ok(fullText.length > briefText.length);
    assert.match(fullText, /qualityScore/);
    assert.match(fullText, /0xA7c82E9775A9594c673E3Fde8a42D3D17dE2B957/);
  });

  it("serves OpenAPI 3.1 with contact and x-payment-info", async () => {
    const response = await fetch(`${baseUrl}/openapi.json`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    const body = (await response.json()) as {
      openapi?: string;
      info?: { contact?: { name?: string; url?: string; email?: string } };
      paths?: Record<string, { get?: { security?: unknown[]; "x-payment-info"?: { price?: string; asset?: string; network?: string; payTo?: string } } }>;
    };
    assert.equal(body.openapi, "3.1.0");
    assert.deepEqual(body.info?.contact, {
      name: "wallyweb",
      url: "https://wallyweb.com",
      email: "shawn@wallyweb.com"
    });
    for (const path of ["/", "/health", "/status", "/llms.txt", "/llms-full.txt", "/openapi.json", "/.well-known/x402", "/.well-known/x402.json", "/.well-known/402index-verify.txt", "/favicon.ico"]) {
      assert.deepEqual(body.paths?.[path]?.get?.security, [], path);
    }
    assert.equal(body.paths?.["/v1/x402/recommend"]?.get?.security, undefined);
    const payment = body.paths?.["/v1/x402/recommend"]?.get?.["x-payment-info"];
    assert.equal(payment?.price, "$0.005");
    assert.equal(payment?.asset, "USDC");
    assert.equal(payment?.network, "eip155:8453");
    assert.equal(payment?.payTo, "0xA7c82E9775A9594c673E3Fde8a42D3D17dE2B957");
  });

  it("serves a favicon at the API root", async () => {
    const response = await fetch(`${baseUrl}/favicon.ico`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /image\/x-icon/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length > 22);
    assert.equal(bytes.readUInt16LE(0), 0);
    assert.equal(bytes.readUInt16LE(2), 1);
  });

  it("serves the x402 v2 discovery document at both well-known paths", async () => {
    const json = await fetch(`${baseUrl}/.well-known/x402.json`);
    const alias = await fetch(`${baseUrl}/.well-known/x402`);
    assert.equal(json.status, 200);
    assert.equal(alias.status, 200);
    assert.match(json.headers.get("content-type") ?? "", /application\/json/);
    assert.match(alias.headers.get("content-type") ?? "", /application\/json/);
    const body = (await json.json()) as {
      x402Version?: number;
      resources?: Array<{
        resource?: string;
        type?: string;
        x402Version?: number;
        accepts?: Array<{ scheme?: string; network?: string; amount?: string; payTo?: string }>;
        extensions?: { bazaar?: unknown };
      }>;
    };
    assert.equal(body.x402Version, 2);
    assert.equal(body.resources?.[0]?.resource, "https://compass.wallyweb.com/v1/x402/recommend");
    assert.equal(body.resources?.[0]?.type, "http");
    assert.equal(body.resources?.[0]?.x402Version, 2);
    assert.equal(body.resources?.[0]?.accepts?.[0]?.scheme, "exact");
    assert.equal(body.resources?.[0]?.accepts?.[0]?.network, "eip155:8453");
    assert.equal(body.resources?.[0]?.accepts?.[0]?.amount, "5000");
    assert.equal(body.resources?.[0]?.accepts?.[0]?.payTo, "0xA7c82E9775A9594c673E3Fde8a42D3D17dE2B957");
    assert.ok(body.resources?.[0]?.extensions?.bazaar);
    assert.equal(await alias.text(), JSON.stringify(body));
  });

  it("serves the 402index domain verification file without payment", async () => {
    const response = await fetch(`${baseUrl}/.well-known/402index-verify.txt`, { redirect: "manual" });
    assert.equal(response.status, 200);
    assert.equal(response.redirected, false);
    assert.equal(response.headers.get("location"), null);
    assert.match(response.headers.get("content-type") ?? "", /^text\/plain/);
    assert.equal(response.headers.get("payment-required"), null);
    assert.equal(response.headers.get("x-payment-required"), null);
    assert.equal(await response.text(), "ce7a04cf09ca01daee3b918f18c6bdff6dcb6b95d414052a7f17e9ddc1776ff7\n");
  });
});

function readPaymentChallenge(response: globalThis.Response) {
  const header = response.headers.get("payment-required") || response.headers.get("x-payment-required");
  assert.ok(header, `missing payment header: ${[...response.headers.keys()].join(",")}`);
  return JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as {
    accepts?: Array<{ amount?: string; network?: string; scheme?: string }>;
    resource?: { url?: string; description?: string };
    extensions?: { bazaar?: unknown };
  };
}
