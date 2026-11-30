import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, describe, it } from "node:test";
import { FacilitatorTimeoutError, HTTPFacilitatorClient, type FacilitatorClient } from "@x402/core/server";
import type { Network, PaymentPayload, PaymentRequirements, SupportedResponse } from "@x402/core/types";
import { createApp } from "../src/app.js";
import { toHttpError } from "../src/http-errors.js";
import { FACILITATOR_RETRY_AFTER_SECONDS, ResilientFacilitator, staticExactSupported } from "../src/supported-cache.js";

const NETWORK = "eip155:8453" as Network;
const facilitators: ResilientFacilitator[] = [];

after(() => {
  for (const facilitator of facilitators) facilitator.stop();
});

describe("facilitator supported-kinds cache", () => {
  it("returns the static exact kind without waiting on a hung /supported call", async () => {
    let calls = 0;
    const facilitator = track(
      new ResilientFacilitator(hangingClient(), () => {
        calls += 1;
        return new Promise(() => {});
      }, NETWORK, {
        autoStart: true,
        supportedTimeoutMs: 40,
        initialBackoffMs: 20,
        maxBackoffMs: 40
      })
    );

    const started = Date.now();
    const supported = await facilitator.getSupported();
    assert.ok(Date.now() - started < 50, `getSupported waited ${Date.now() - started}ms`);
    assert.equal(supported.kinds[0]?.scheme, "exact");
    assert.equal(supported.kinds[0]?.network, NETWORK);
    assert.equal(supported.kinds[0]?.x402Version, 2);

    await delay(180);
    assert.ok(calls >= 2, `expected a background retry, saw ${calls} /supported attempts`);
    const stillCached = await facilitator.getSupported();
    assert.equal(stillCached.kinds[0]?.scheme, "exact");
  });

  it("keeps the last good cache when a later refresh fails or drops exact", async () => {
    const live = staticExactSupported(NETWORK);
    live.extensions = ["bazaar"];
    const missingExact = staticExactSupported(NETWORK);
    missingExact.kinds = [{ x402Version: 2, scheme: "exact", network: "eip155:1" as Network }];
    const steps: Array<"down" | "live" | "missing"> = ["down", "live", "missing"];
    const facilitator = track(
      new ResilientFacilitator(hangingClient(), () => {
        const step = steps.shift();
        if (step === "live") return Promise.resolve(live);
        if (step === "missing") return Promise.resolve(missingExact);
        return Promise.reject(new Error(step ?? "no more scripted responses"));
      }, NETWORK, { autoStart: false })
    );

    await facilitator.refreshSupported();
    assert.deepEqual((await facilitator.getSupported()).extensions, []);

    await facilitator.refreshSupported();
    assert.deepEqual((await facilitator.getSupported()).extensions, ["bazaar"]);

    await facilitator.refreshSupported();
    assert.deepEqual((await facilitator.getSupported()).extensions, ["bazaar"]);
  });

  it("rejects a hung verify within the paid deadline", async () => {
    const facilitator = track(
      new ResilientFacilitator(hangingClient(), () => new Promise(() => {}), NETWORK, {
        autoStart: false,
        paidTimeoutMs: 80
      })
    );
    const started = Date.now();
    await assert.rejects(
      () => facilitator.verify({} as PaymentPayload, {} as PaymentRequirements),
      (error: unknown) => error instanceof FacilitatorTimeoutError && /verify/.test(error.message)
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 500, `verify waited ${elapsed}ms`);
  });

  it("maps a facilitator timeout to 503 with Retry-After", () => {
    const httpError = toHttpError(new FacilitatorTimeoutError("settle", 8_000));
    assert.equal(httpError.status, 503);
    assert.equal(httpError.retryAfter, FACILITATOR_RETRY_AFTER_SECONDS);
    assert.equal(httpError.body.code, "facilitator_unavailable");
  });
});

describe("unpaid 402 while the facilitator accepts and never responds", () => {
  it("returns 402 quickly for the bare URL and a priced query, then 503 when verify hangs", async () => {
    const hung = createServer((_req, res) => {
      void res;
    });
    await listen(hung);
    const port = (hung.address() as AddressInfo).port;
    const inner = new HTTPFacilitatorClient({
      url: `http://127.0.0.1:${port}`,
      timeoutMs: 300
    });
    const facilitator = track(
      new ResilientFacilitator(inner, () => inner.getSupported(), NETWORK, {
        supportedTimeoutMs: 300,
        paidTimeoutMs: 300,
        initialBackoffMs: 1_000,
        maxBackoffMs: 1_000
      })
    );
    const app = createApp({ facilitator });
    const server = app.listen(0);
    await listen(server);
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      for (const path of ["/v1/x402/recommend", "/v1/x402/recommend?q=wallet"]) {
        const started = Date.now();
        const response = await fetch(`${baseUrl}${path}`);
        const elapsed = Date.now() - started;
        assert.equal(response.status, 402, `${path} returned ${response.status} in ${elapsed}ms`);
        assert.ok(elapsed < 1_000, `${path} took ${elapsed}ms; a hung facilitator must not stall the 402`);
        const header = response.headers.get("payment-required") || response.headers.get("x-payment-required");
        assert.ok(header);
        const challenge = JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as {
          accepts?: Array<{ scheme?: string; network?: string; amount?: string }>;
          extensions?: { bazaar?: unknown };
        };
        assert.equal(challenge.accepts?.[0]?.scheme, "exact");
        assert.equal(challenge.accepts?.[0]?.network, "eip155:8453");
        assert.equal(challenge.accepts?.[0]?.amount, "5000");
        assert.ok(challenge.extensions?.bazaar);
      }

      const challengeResponse = await fetch(`${baseUrl}/v1/x402/recommend?q=wallet`);
      const challengeHeader =
        challengeResponse.headers.get("payment-required") || challengeResponse.headers.get("x-payment-required");
      assert.ok(challengeHeader);
      const challenge = JSON.parse(Buffer.from(challengeHeader, "base64url").toString("utf8")) as {
        accepts?: unknown[];
      };
      const payload = {
        x402Version: 2,
        accepted: challenge.accepts?.[0],
        payload: { signature: "0x", authorization: {} }
      };
      const started = Date.now();
      const paid = await fetch(`${baseUrl}/v1/x402/recommend?q=wallet`, {
        headers: {
          "payment-signature": Buffer.from(JSON.stringify(payload)).toString("base64")
        }
      });
      const elapsed = Date.now() - started;
      const body = await paid.text();
      assert.equal(paid.status, 503, `paid probe returned ${paid.status} in ${elapsed}ms: ${body}`);
      assert.equal(paid.headers.get("retry-after"), String(FACILITATOR_RETRY_AFTER_SECONDS));
      assert.match(body, /facilitator_unavailable/);
      assert.ok(elapsed < 1_500, `paid verify waited ${elapsed}ms`);
    } finally {
      facilitator.stop();
      await close(server);
      await close(hung);
    }
  });
});

function track(facilitator: ResilientFacilitator) {
  facilitators.push(facilitator);
  return facilitator;
}

function hangingClient(): FacilitatorClient {
  return {
    getSupported: () => new Promise<SupportedResponse>(() => {}),
    verify: () => new Promise(() => {}),
    settle: () => new Promise(() => {})
  };
}

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function listen(server: Server) {
  if (server.listening) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function close(server: Server) {
  server.closeAllConnections?.();
  return new Promise<void>((resolve, reject) => {
    server.close(error => (error ? reject(error) : resolve()));
  });
}
