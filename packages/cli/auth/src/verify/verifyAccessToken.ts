import { createVenusService } from "@fern-api/core";

import { FernOrganizationToken } from "../FernToken.js";

const SCOPED_KEY_PREFIX = "fern_scoped_";

export async function verifyAccessToken(token: FernOrganizationToken): Promise<boolean> {
    const venus = createVenusService({ token: token.value });
    if (token.value.startsWith(SCOPED_KEY_PREFIX)) {
        const response = await venus.apiKeys.getTokenMetadata({ token: token.value });
        return response.ok && response.body.status.type === "active";
    }
    const response = await venus.organization.getMyOrganizationFromScopedToken();
    return response.ok;
}
