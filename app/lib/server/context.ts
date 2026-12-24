import { createContext } from "react-router";
import type { Tenant } from "./tenant";

/** Cloudflare ExecutionContext, set per request in workers/app.ts. */
export const executionContext = createContext<ExecutionContext>();

/** Per-request CSP nonce (see security-headers.ts), set in workers/app.ts. */
export const nonceContext = createContext<string>();

/** Tenant of the request Host (T7.1), set in workers/app.ts before anything reads D1. */
export const tenantContext = createContext<Tenant>();

/** Set (to the base domain) instead of `tenantContext` for the platform apex host. */
export const apexContext = createContext<string | null>(null);
