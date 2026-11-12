import type { Tokens } from "@/types/api";
import { useAuthStore } from "@/stores/auth";

/**
 * Typed fetch wrapper for the NEXUS REST API.
 * - Base path /api/v1 (nginx proxies to the backend).
 * - Unwraps the consistent error envelope into ApiError.
 * - Performs exactly one automatic token refresh + retry on 401.
 * - Supports AbortSignal for react-query cancellation.
 */

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "/api/v1";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type QueryParams = Record<string, string | number | boolean | undefined>;

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  params?: QueryParams;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Internal: true after we already retried following a token refresh. */
  isRetry?: boolean;
};

function buildUrl(path: string, params?: QueryParams): string {
  let url = `${API_BASE_URL}${path.startsWith("/") ? path : `/${path}`}`;
  if (params) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) search.set(key, String(value));
    }
    const qs = search.toString();
    if (qs) url = `${url}?${qs}`;
  }
  return url;
}

async function parseErrorBody(response: Response): Promise<ApiError> {
  let code = "internal_error";
  let message = `Request failed with status ${response.status}`;
  let details: unknown = undefined;
  try {
    const body = (await response.json()) as {
      error?: { code?: string; message?: string; details?: unknown };
    };
    if (body?.error) {
      code = body.error.code ?? code;
      message = body.error.message ?? message;
      details = body.error.details;
    }
  } catch {
    // Non-JSON error body — keep defaults.
  }
  return new ApiError(response.status, code, message, details);
}

/** Shared single-flight refresh so parallel 401s only refresh once. */
let refreshInFlight: Promise<boolean> | null = null;

async function performTokenRefresh(): Promise<boolean> {
  const { tokens, setTokens } = useAuthStore.getState();
  if (!tokens?.refresh_token) return false;
  try {
    const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: tokens.refresh_token }),
    });
    if (!response.ok) return false;
    // Contract: 200 { tokens }
    const data = (await response.json()) as { tokens: Tokens };
    if (!data?.tokens?.access_token) return false;
    setTokens(data.tokens);
    return true;
  } catch {
    return false;
  }
}

export async function tryRefreshTokens(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = performTokenRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

/** Endpoints where a 401 must NOT trigger the refresh/retry dance. */
function shouldSkipRefresh(path: string): boolean {
  return (
    path.startsWith("/auth/refresh") ||
    path === "/auth/login" ||
    path === "/auth/register" ||
    path === "/auth/logout"
  );
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, params, signal, headers = {}, isRetry = false } = options;

  const authState = useAuthStore.getState();
  const requestHeaders: Record<string, string> = { ...headers };
  if (!(body instanceof FormData)) {
    requestHeaders["Content-Type"] = "application/json";
  }
  if (authState.tokens?.access_token) {
    requestHeaders["Authorization"] = `Bearer ${authState.tokens.access_token}`;
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path, params), {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "network_error", "Network request failed. Check your connection.");
  }

  if (response.status === 401 && !isRetry && !shouldSkipRefresh(path)) {
    const refreshed = await tryRefreshTokens();
    if (refreshed) {
      return request<T>(path, { ...options, isRetry: true });
    }
    // Refresh failed — hard logout so the guard redirects to login.
    useAuthStore.getState().logout();
    throw new ApiError(401, "unauthorized", "Your session has expired. Please sign in again.");
  }

  if (!response.ok) {
    throw await parseErrorBody(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  try {
    return (await response.json()) as T;
  } catch {
    return undefined as T;
  }
}

export const api = {
  get<T>(path: string, params?: QueryParams, signal?: AbortSignal): Promise<T> {
    return request<T>(path, { method: "GET", params, signal });
  },
  post<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return request<T>(path, { method: "POST", body, signal });
  },
  put<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return request<T>(path, { method: "PUT", body, signal });
  },
  patch<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return request<T>(path, { method: "PATCH", body, signal });
  },
  delete<T>(path: string, signal?: AbortSignal): Promise<T> {
    return request<T>(path, { method: "DELETE", signal });
  },
  /** multipart/form-data upload (e.g. POST /documents/upload). */
  upload<T>(path: string, formData: FormData, signal?: AbortSignal): Promise<T> {
    return request<T>(path, { method: "POST", body: formData, signal });
  },
};

/** Convenience escape hatch for one-off fetches (e.g. health endpoints). */
export { request as apiRequest };

export function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}
