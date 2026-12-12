import { createRemoteJWKSet, jwtVerify } from "jose";

import type { WorkerEnv } from "./types";

export interface AuthenticatedUser {
    email: string;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getJwks(teamDomain: string) {
    let jwks = jwksCache.get(teamDomain);
    if (!jwks) {
        jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
        jwksCache.set(teamDomain, jwks);
    }
    return jwks;
}

function readCookie(cookieHeader: string | null, name: string): string | null {
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        if (part.slice(0, index).trim() === name) {
            try {
                return decodeURIComponent(part.slice(index + 1).trim());
            } catch {
                return null;
            }
        }
    }
    return null;
}

export async function verifyAccessUser(request: Request, env: WorkerEnv): Promise<AuthenticatedUser | null> {
    if (!request.headers.get("cf-ray") && env.DEV_USER_EMAIL?.trim()) {
        return { email: env.DEV_USER_EMAIL.trim() };
    }

    const teamDomain = (env.CF_ACCESS_TEAM_DOMAIN || "").trim().replace(/\/+$/, "");
    const audience = (env.CF_ACCESS_AUD || "").trim();
    if (!teamDomain || !audience) return null;

    const token =
        request.headers.get("cf-access-jwt-assertion")?.trim() ||
        readCookie(request.headers.get("cookie"), "CF_Authorization");
    if (!token) return null;

    try {
        const { payload } = await jwtVerify(token, getJwks(teamDomain), {
            issuer: teamDomain,
            audience,
        });
        const email = typeof payload.email === "string" ? payload.email.trim() : "";
        return email ? { email } : null;
    } catch {
        return null;
    }
}
