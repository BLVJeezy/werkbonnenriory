/** The read-only connection of yordi@riory.be: its own slot and the smallest scope set that can read mail. */
export const VENDOR_MAIL_SCOPES = ["openid", "profile", "email", "offline_access", "User.Read", "Mail.Read"];
export const VENDOR_CONNECTION_SLOT = "microsoft_outlook_yordi";

/** GET only: this module has no way to send, move, change or delete mail. */
export function vendorGraph(connectionAPIKey: string) {
  return async (path: string): Promise<Response> => {
    const { callAsAppUser } = await import("@/integrations/lovable/appUserConnector");
    return callAsAppUser({ gatewayBaseUrl: "https://connector-gateway.lovable.dev", connectionAPIKey, connectorId: "microsoft_outlook", path, requiredScopes: VENDOR_MAIL_SCOPES });
  };
}
