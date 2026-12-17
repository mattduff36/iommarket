export const deliveryLabels = {
  queued: "Queued",
  accepted: "Accepted by email provider",
  delivered: "Delivered",
  failed: "Delivery failed",
  unknown: "Delivery unconfirmed",
  simulated: "Simulated only",
} as const;

export type DeliveryState = keyof typeof deliveryLabels;
export interface DeliveryEntry {
  id: string;
  state: DeliveryState;
  providerId?: string;
}

export function lastDelivery(log: unknown): DeliveryEntry | undefined {
  if (!Array.isArray(log)) return;
  for (let i = log.length - 1; i >= 0; i--) {
    const item = log[i]?.delivery;
    if (typeof item?.id === "string" && Object.hasOwn(deliveryLabels, item.state)) return item;
  }
}

export function deliveryEvent(id: string, state: DeliveryState, providerId?: string) {
  return {
    at: new Date().toISOString(),
    message: "Invitation email · " + deliveryLabels[state],
    delivery: { id, state, ...(providerId ? { providerId } : {}) },
  };
}

export function providerState(event: string): DeliveryState {
  if (["delivered", "opened", "clicked"].includes(event)) return "delivered";
  if (["bounced", "failed", "suppressed", "complained"].includes(event)) return "failed";
  return ["sent", "queued", "scheduled"].includes(event) ? "accepted" : "unknown";
}
