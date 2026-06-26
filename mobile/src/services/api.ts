// =============================================================================
// Warraa Mobile — API Service Layer
// =============================================================================

import AsyncStorage from '@react-native-async-storage/async-storage';

const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? 'https://api.warraa.com.pg/api/v1';

async function getToken(): Promise<string | null> {
  return AsyncStorage.getItem('warraa_token');
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const token = await getToken();

  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });

  const data = await res.json();

  if (!res.ok) {
    throw new Error(data?.error ?? `HTTP ${res.status}`);
  }

  return data;
}

// ─── Orders ───────────────────────────────────────────────────────────────────

export interface CreateOrderPayload {
  volume_requested_l: number;
  delivery_lng: number;
  delivery_lat: number;
}

export const OrdersApi = {
  list:          (status?: string) =>
    request<{ success: true; data: any[] }>(`/orders${status ? `?status=${status}` : ''}`),

  get:           (id: string) =>
    request<{ success: true; data: any }>(`/orders/${id}`),

  create:        (payload: CreateOrderPayload) =>
    request<{ success: true; data: { orderId: string; status: string } }>('/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  accept:        (id: string) =>
    request<{ success: true; data: any }>(`/orders/${id}/accept`, { method: 'POST' }),

  markDispatched:(id: string) =>
    request<{ success: true; data: any }>(`/orders/${id}/dispatch`, { method: 'POST' }),

  markDelivered: (id: string, meter_photo_url: string, driver_notes?: string) =>
    request<{ success: true; data: any }>(`/orders/${id}/deliver`, {
      method: 'POST',
      body: JSON.stringify({ meter_photo_url, driver_notes }),
    }),

  release:       (id: string) =>
    request<{ success: true; data: any }>(`/orders/${id}/release`, { method: 'POST' }),

  refund:        (id: string) =>
    request<{ success: true; data: any }>(`/orders/${id}/refund`, { method: 'POST' }),
};

// ─── Admin ────────────────────────────────────────────────────────────────────

export const AdminApi = {
  metrics: () => request<{ success: true; data: any }>('/admin/metrics'),
  disputes: () => request<{ success: true; data: any[] }>('/orders?status=disputed'),
};

// ─── Auth ─────────────────────────────────────────────────────────────────────

export const AuthApi = {
  login: (phone_number: string, password: string) =>
    request<{ success: true; data: { token: string; user: any } }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ phone_number, password }),
    }),
};
