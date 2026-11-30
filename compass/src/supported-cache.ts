import { FacilitatorTimeoutError, type FacilitatorClient } from "@x402/core/server";
import type { Network, PaymentPayload, PaymentRequirements, SupportedResponse } from "@x402/core/types";

/** Background `/supported` refresh. Short enough that a hung facilitator cannot stall startup. */
export const SUPPORTED_REFRESH_TIMEOUT_MS = 4_000;

/** Verify and settle deadline. Under the 60s Lambda timeout, and far under the SDK's 90s default. */
export const PAID_FACILITATOR_TIMEOUT_MS = 8_000;

export const FACILITATOR_RETRY_AFTER_SECONDS = 5;

const INITIAL_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
const SUCCESS_INTERVAL_MS = 15 * 60 * 1000;

export type ResilientFacilitatorOptions = {
  supportedTimeoutMs?: number;
  paidTimeoutMs?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  successIntervalMs?: number;
  autoStart?: boolean;
};

/**
 * Facilitator client whose `getSupported()` never touches the network.
 *
 * `@x402/express` awaits facilitator `/supported` before it can build a 402.
 * The SDK default for that call is 90s, and a timeout becomes HTTP 502, so a
 * hung CDP facilitator takes the unpaid challenge down with it. Exact EVM
 * requirements do not read facilitator extras (USDC and the amount come from
 * the route price), so a static `exact` / `eip155:8453` kind is enough to
 * serve the challenge. A background refresh replaces that cache only when the
 * live response still includes the same kind.
 */
export class ResilientFacilitator implements FacilitatorClient {
  private cache: SupportedResponse;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private backoffMs: number;
  private readonly supportedTimeoutMs: number;
  private readonly paidTimeoutMs: number;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly successIntervalMs: number;

  constructor(
    private readonly inner: FacilitatorClient,
    private readonly loadSupported: () => Promise<SupportedResponse>,
    private readonly network: Network,
    options: ResilientFacilitatorOptions = {}
  ) {
    this.cache = staticExactSupported(network);
    this.supportedTimeoutMs = options.supportedTimeoutMs ?? SUPPORTED_REFRESH_TIMEOUT_MS;
    this.paidTimeoutMs = options.paidTimeoutMs ?? PAID_FACILITATOR_TIMEOUT_MS;
    this.initialBackoffMs = options.initialBackoffMs ?? INITIAL_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? MAX_BACKOFF_MS;
    this.successIntervalMs = options.successIntervalMs ?? SUCCESS_INTERVAL_MS;
    this.backoffMs = this.initialBackoffMs;
    if (options.autoStart !== false) this.schedule(0);
  }

  getSupported(): Promise<SupportedResponse> {
    return Promise.resolve(this.cache);
  }

  verify(paymentPayload: PaymentPayload, paymentRequirements: PaymentRequirements) {
    return withDeadline(this.inner.verify(paymentPayload, paymentRequirements), this.paidTimeoutMs, "verify");
  }

  settle(paymentPayload: PaymentPayload, paymentRequirements: PaymentRequirements) {
    return withDeadline(this.inner.settle(paymentPayload, paymentRequirements), this.paidTimeoutMs, "settle");
  }

  /** One refresh attempt. Keeps the last good cache when the facilitator is down or omits exact. */
  refreshSupported(): Promise<void> {
    return this.refresh();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delayMs: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh();
    }, delayMs);
    this.timer.unref?.();
  }

  private async refresh() {
    if (this.stopped) return;
    try {
      const live = await withDeadline(this.loadSupported(), this.supportedTimeoutMs, "supported");
      if (this.stopped) return;
      if (includesExactOnNetwork(live, this.network)) {
        this.cache = live;
        this.backoffMs = this.initialBackoffMs;
        this.schedule(this.successIntervalMs);
        return;
      }
    } catch {
      // Last good cache, including the static exact/USDC kind, stays in place.
    }
    if (this.stopped) return;
    const delayMs = this.backoffMs;
    this.backoffMs = Math.min(delayMs * 2, this.maxBackoffMs);
    this.schedule(delayMs);
  }
}

export function staticExactSupported(network: Network): SupportedResponse {
  return {
    kinds: [
      {
        x402Version: 2,
        scheme: "exact",
        network
      }
    ],
    extensions: [],
    signers: {}
  };
}

function includesExactOnNetwork(response: SupportedResponse, network: Network) {
  return response.kinds.some(
    kind => kind.x402Version === 2 && kind.scheme === "exact" && kind.network === network
  );
}

function withDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
  operation: "verify" | "settle" | "supported"
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new FacilitatorTimeoutError(operation, timeoutMs));
    }, timeoutMs);
  });
  // Promise.race does not cancel the loser. A later rejection must stay handled.
  promise.then(
    () => undefined,
    () => undefined
  );
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
