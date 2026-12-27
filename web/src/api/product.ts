/** Event detail, exports, source maps and the instance's IP database. See docs/contract.md. */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Days } from './analytics';
import { api } from './http';
import type { Origin } from './types';

export interface EventDay {
  date: string;
  count: number;
  visits: number;
  value: number;
}

export interface PropValue {
  value: string;
  count: number;
  visits: number;
  sum: number;
}

export interface EventDetail {
  name: string;
  count: number;
  visits: number;
  value: number;
  days: EventDay[];
  /** Property names seen on the event, most common first. */
  props: string[];
  prop: string;
  values: PropValue[];
  truncated: boolean;
}

export function useEventDetail(projectId: string, name: string, prop: string, days: Days) {
  return useQuery({
    queryKey: ['projects', projectId, 'analytics', 'event', name, prop, days] as const,
    queryFn: () => api.get<EventDetail>(`/projects/${projectId}/event`, { name, prop, days }),
    placeholderData: keepPreviousData,
    enabled: Boolean(projectId && name),
  });
}

export interface ProductUser {
  id: string;
  /** Empty when only the backend has named them. */
  visitorId: string;
  name: string;
  email: string;
  accounts: string[];
  signedUpAt: number;
  /** False when `signedUpAt` is only when kimmi first saw them. */
  exact: boolean;
  signupPath: string;
  /** Null when kimmi was not there before they signed up. */
  origin: Origin | null;
  country: string;
  countryCode: string;
  lastSeen: number;
  visits: number;
  actions: number;
  topActions: { name: string; count: number }[];
}

type Counts = { name: string; count: number }[];

export interface UsersReport {
  total: number;
  signups: number;
  previous: number;
  active: number;
  idle: number;
  days: { date: string; signups: number }[];
  sources: Counts;
  channels: Counts;
  campaigns: Counts;
  landings: Counts;
  countries: Counts;
  items: ProductUser[];
}

export function useUsers(projectId: string, days: Days) {
  return useQuery({
    queryKey: ['projects', projectId, 'analytics', 'users', days] as const,
    queryFn: () => api.get<UsersReport>(`/projects/${projectId}/users`, { days }),
    placeholderData: keepPreviousData,
    enabled: Boolean(projectId),
  });
}

/** Where the browser downloads an export from. */
export const exportHref = (projectId: string, file: 'visits' | 'events' | 'visitors', days?: number) =>
  `/api/v1/projects/${projectId}/export/${file}.csv${days ? `?days=${days}` : ''}`;

export interface SourceMap {
  id: string;
  release: string;
  name: string;
  sizeBytes: number;
  createdAt: number;
}

const mapsKey = (projectId: string) => ['projects', projectId, 'sourcemaps'] as const;

export function useSourceMaps(projectId: string) {
  return useQuery({
    queryKey: mapsKey(projectId),
    queryFn: () => api.get<SourceMap[]>(`/projects/${projectId}/sourcemaps`),
    enabled: Boolean(projectId),
  });
}

/** Deletes one release's maps. */
export function useDeleteSourceMaps(projectId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (release: string) =>
      api.delete<{ deleted: number }>(`/projects/${projectId}/sourcemaps?release=${encodeURIComponent(release)}`),
    onSuccess: () => void client.invalidateQueries({ queryKey: mapsKey(projectId) }),
  });
}

export type GeoLevel = 'off' | 'country' | 'city';

export interface GeoStatus {
  level: GeoLevel;
  /** What this server answers from right now. */
  loaded: GeoLevel;
  release: string;
  sizeBytes: number;
  downloading: boolean;
  error: string;
  checkedAt: number;
}

const geoKey = ['instance', 'geo'] as const;

export function useGeo(enabled = true) {
  return useQuery({
    queryKey: geoKey,
    enabled,
    queryFn: () => api.get<GeoStatus>('/instance/geo'),
    // While a database is on its way the page follows it.
    refetchInterval: (query) => (query.state.data?.downloading ? 1500 : 30_000),
  });
}

export function useSetGeo() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (level: GeoLevel) => api.put<GeoStatus>('/instance/geo', { level }),
    onSuccess: (status) => client.setQueryData(geoKey, status),
  });
}
