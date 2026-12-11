import { lookup } from "node:dns/promises";
import { isDisallowedAddress } from "@enoia/chat-orchestrator";
import net from "node:net";
import { DestinationLookupError } from "./destination-lookup-error";

export { isDisallowedAddress } from "@enoia/chat-orchestrator";

export function privateDestinationsAllowed(): boolean {
  return (
    process.env.KANEO_ALLOW_PRIVATE_WEBHOOK_DESTINATIONS === "true" ||
    process.env.KANEO_ALLOW_PRIVATE_WEBHOOK_DESTINATIONS === "1"
  );
}

export function nonRoutableDestinationMessage(label: string): string {
  return `${label} destination resolves to a non-routable address`;
}

export async function assertPublicDestination(
  destinationUrl: string,
  label: string,
): Promise<void> {
  const url = new URL(destinationUrl);

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error(`${label} URL must use http or https`);
  }

  if (privateDestinationsAllowed()) {
    return;
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isDisallowedAddress(hostname)) {
    throw new Error(nonRoutableDestinationMessage(label));
  }

  // Literal addresses do not use the socket's DNS lookup callback. Validate
  // them here, and avoid looking up bracketed IPv6 literals as hostnames.
  if (net.isIP(hostname)) return;

  const addresses = await lookup(hostname, { all: true, verbatim: true }).catch(
    () => {
      throw new DestinationLookupError(label);
    },
  );
  if (addresses.length === 0) {
    throw new DestinationLookupError(label);
  }

  if (addresses.some((entry) => isDisallowedAddress(entry.address))) {
    throw new Error(nonRoutableDestinationMessage(label));
  }
}
