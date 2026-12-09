// ============================================
// SIEGE Client — API Client
// ============================================
// Centralized fetch wrapper with auth headers.
// Calls go to same-origin /api/* (proxied to the server by
// src/app/api/[...path]/route.ts) unless NEXT_PUBLIC_API_ORIGIN is set.
// ============================================

import { sebHeaders } from '@/lib/seb';

// Optional cross-origin API base. The old NEXT_PUBLIC_API_URL is deliberately ignored:
// same-origin /api is required for Safe Exam Browser request hashes.
const baseUrl = process.env.NEXT_PUBLIC_API_ORIGIN ?? '';

/** Error carrying the server's machine-readable code (e.g. SEB_REQUIRED). */
export class ApiError extends Error {
  status: number;
  code?: string;
  details?: Record<string, unknown>;

  constructor(message: string, status: number, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('siege_token');
}

/**
 * Authenticated fetch wrapper.
 * Attaches `Authorization: Bearer <token>`, JSON content type and, inside
 * Safe Exam Browser, the SEB JavaScript-API keys.
 *
 * @throws ApiError if the response is not ok
 */
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(await sebHeaders()),
    ...((init.headers as Record<string, string>) ?? {}),
  };

  if (token) {
    headers['authorization'] = `Bearer ${token}`;
  }

  const response = await fetch(`${baseUrl}${path}`, { ...init, headers });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const message = body?.error?.message || body?.errors?.[0]?.msg || `Request failed with ${response.status}`;
    throw new ApiError(message, response.status, body?.error?.code, body?.error?.details);
  }

  return response.json() as Promise<T>;
}
