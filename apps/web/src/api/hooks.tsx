import type { ApiResponse, ApiRouteKey } from '@handy-os/contracts';
import {
  QueryClient,
  useMutation,
  useQuery,
  useQueries,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { uploadJobFile, type UploadKind } from '../lib/files';
import { ApiFailure, type ApiClient } from './client';

const ApiContext = createContext<ApiClient | null>(null);
export const ApiProvider = ApiContext.Provider;

export function useApiClient(): ApiClient {
  const client = useContext(ApiContext);
  if (!client) throw new Error('nothing provides the API client: this screen is outside the signed-in app');
  return client;
}

/** How often a list that changes under someone refreshes by itself. */
export const LIVE_REFRESH_MS = 30_000;

/** How often those lists still refresh while the live stream is open: a safety net, not the way changes arrive. */
export const LIVE_STREAMED_REFRESH_MS = 120_000;

let streamOpen = false;
/** Set by the live stream (`useDeskLive`). Read by every polling list, each time it schedules its next read. */
export const setStreamOpen = (open: boolean) => {
  streamOpen = open;
};
/** An interval that slows to the safety net while the stream is open and leaves other intervals alone. */
const pollEvery = (ms: number | undefined) =>
  ms === undefined ? undefined : () => (streamOpen && ms === LIVE_REFRESH_MS ? LIVE_STREAMED_REFRESH_MS : ms);

/** One cache per sign-in: what one person was shown is gone when the next signs in. */
export const createQueryClient = (): QueryClient =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        // A refusal is an answer, not a fault: asking again gets the same one.
        retry: (failures, error) => !(error instanceof ApiFailure && error.status >= 400) && failures < 2,
      },
    },
  });

/** Where a route's answer is cached. */
export const routeKey = (key: ApiRouteKey, params?: Readonly<Record<string, string>>) => [
  key,
  params ?? null,
];

/** Read one route of the contract, cached by the route and its parameters. */
export function useRoute<K extends ApiRouteKey>(
  key: K,
  params?: Readonly<Record<string, string>>,
  options: { refetchInterval?: number; enabled?: boolean } = {},
): UseQueryResult<ApiResponse<K>, Error> {
  const client = useApiClient();
  const { refetchInterval, ...rest } = options;
  const interval = pollEvery(refetchInterval);
  return useQuery({
    queryKey: routeKey(key, params),
    queryFn: () => client.get(key, params),
    ...rest,
    ...(interval ? { refetchInterval: interval } : {}),
  });
}

export function useJobSheets(jobIds: readonly string[]) {
  const client = useApiClient();
  return useQueries({
    queries: jobIds.map((jobId) => ({
      queryKey: ['jobSheet', { jobId }],
      queryFn: () => client.get('jobSheet', { jobId }),
      refetchInterval: pollEvery(LIVE_REFRESH_MS),
    })),
  });
}

/** Post to one route of the contract; once it has answered, the routes it changes are read again. */
export function usePost<K extends ApiRouteKey>(
  key: K,
  params: Readonly<Record<string, string>>,
  changes: readonly ApiRouteKey[],
): UseMutationResult<ApiResponse<K>, Error, unknown> {
  const client = useApiClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (body: unknown) => client.post(key, params, body),
    onSuccess: () =>
      Promise.all(changes.map((changed) => queries.invalidateQueries({ queryKey: [changed] }))),
  });
}

/** Upload a job file and read the job sheet again, so the new photo is on it. */
export function useJobFileUpload(jobId: string) {
  const client = useApiClient();
  const queries = useQueryClient();
  return async (file: File, kind: UploadKind, taskId?: string) => {
    const stored = await uploadJobFile(client, jobId, file, kind, taskId);
    await queries.invalidateQueries({ queryKey: ['jobSheet'] });
    return stored;
  };
}

/** The API's word for why a read failed, when it failed by refusal. */
export const refusalOf = (error: unknown): string | null => (error instanceof ApiFailure ? error.code : null);

/** What the API added to a refusal about why, where it said. */
export const reasonOf = (error: unknown): string | null =>
  error instanceof ApiFailure ? (error.reason ?? null) : null;

/** Change one exception, then refresh Ben's queue: a failure too, since a refund that failed may now be pending. */
export function useExceptionAction() {
  const client = useApiClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      key: 'resolveException' | 'reassignException' | 'closeAsSpam';
      exceptionId: string;
      body: unknown;
    }) => client.post(input.key, { exceptionId: input.exceptionId }, input.body),
    onSettled: () => queries.invalidateQueries({ queryKey: ['deskExceptions'] }),
  });
}
