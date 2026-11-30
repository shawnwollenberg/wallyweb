import serverless from "serverless-http";
import { createApp } from "./app.js";

type LambdaContext = {
  callbackWaitsForEmptyEventLoop: boolean;
};

const handle = serverless(createApp());

/**
 * A background `/supported` refresh must not hold the invocation open.
 * The unpaid 402 is already sent; waiting for that fetch would occupy the
 * function until the short refresh timeout.
 */
export const handler = (event: object, context: LambdaContext) => {
  context.callbackWaitsForEmptyEventLoop = false;
  return handle(event, context);
};
