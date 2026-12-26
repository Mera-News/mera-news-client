import {
  GATEWAY_BURST,
  tryTakeImmediate,
  type GatewayRoute,
} from '@/lib/llm/gateway-rate-limiter';

/** Spend `route`'s burst down to `left` requests; the one after those waits for a refill. Reset the limiter first. */
export function leaveRequests(route: GatewayRoute, left = 0): void {
  for (let i = left; i < GATEWAY_BURST; i++) tryTakeImmediate(route, 'interactive');
}
