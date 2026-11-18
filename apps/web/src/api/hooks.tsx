import {
  OFFER_DAYS_REFUSALS,
  OFFER_REFUSALS,
  type ApiResponse,
  type ApiRouteKey,
  type OfferDeclineReason,
  type OfferRefusalReason,
} from '@handy-os/contracts';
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

/** How often the desk asks whether its phone is ringing: a call cannot wait half a minute to show. */
export const CALLS_REFRESH_MS = 4_000;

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

/** Read one route of the contract, cached by the route and its parameters. */
export function useRoute<K extends ApiRouteKey>(
  key: K,
  params?: Readonly<Record<string, string>>,
  options: { refetchInterval?: number; enabled?: boolean } = {},
): UseQueryResult<ApiResponse<K>, Error> {
  const client = useApiClient();
  return useQuery({ queryKey: [key, params ?? null], queryFn: () => client.get(key, params), ...options });
}

export function useJobSheets(jobIds: readonly string[]) {
  const client = useApiClient();
  return useQueries({
    queries: jobIds.map((jobId) => ({
      queryKey: ['jobSheet', { jobId }],
      queryFn: () => client.get('jobSheet', { jobId }),
      refetchInterval: LIVE_REFRESH_MS,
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

/** The server's word that an offer has closed: its clock ran out, or someone else has it. */
export const offerClosed = (error: unknown): boolean =>
  error instanceof ApiFailure && error.status === 409 && error.code === 'closed';

/** Why an answer to an offer was refused (PRD 16): somebody else has it, his time ran out, or it closed. */
export const offerRefusal = (error: unknown): OfferRefusalReason | null => {
  if (!offerClosed(error)) return null;
  const reason = (error as ApiFailure).reason;
  return (OFFER_REFUSALS as readonly string[]).includes(reason ?? '')
    ? (reason as OfferRefusalReason)
    : 'closed';
};

export type OfferDaysRefusal = (typeof OFFER_DAYS_REFUSALS)[number];

/** Why the days he picked to accept were refused (422 `days`), else null. */
export const offerDaysRefusal = (error: unknown): OfferDaysRefusal | null => {
  if (!(error instanceof ApiFailure) || error.status !== 422 || error.code !== 'days') return null;
  return (OFFER_DAYS_REFUSALS as readonly string[]).includes(error.reason ?? '')
    ? (error.reason as OfferDaysRefusal)
    : 'days_needed';
};

/**
 * Accept or decline an offer, then read his work and his day again: on a closed offer too. A
 * closed offer drops out of that read, so `onClosed` is told first, while the caller is still there.
 */
export function useOfferAnswer(
  onClosed?: (reason: OfferRefusalReason) => void,
  onAnswered?: (result: { response: 'accepted' | 'declined' }) => void,
) {
  const client = useApiClient();
  const queries = useQueryClient();
  const reread = () =>
    Promise.all(
      (['handymanWork', 'handymanDay', 'jobSheet'] as const).map((key) =>
        queries.invalidateQueries({ queryKey: [key] }),
      ),
    );
  return useMutation({
    mutationFn: (input: {
      offerId: string;
      response: 'accepted' | 'declined';
      declineReason?: OfferDeclineReason;
      /** The days he picks to accept an offer that asks for them. */
      days?: string[];
    }) =>
      client.post(
        'offerRespond',
        { offerId: input.offerId },
        {
          response: input.response,
          ...(input.response === 'declined' && input.declineReason
            ? { declineReason: input.declineReason }
            : {}),
          ...(input.response === 'accepted' && input.days?.length ? { days: input.days } : {}),
        },
      ),
    onSuccess: (result) => {
      onAnswered?.(result);
      return reread();
    },
    onError: (error) => {
      // A refusal of his days saves nothing: read again, so an offer that no longer asks shows so.
      if (offerDaysRefusal(error)) return reread();
      const reason = offerRefusal(error);
      if (!reason) return undefined;
      onClosed?.(reason);
      return reread();
    },
  });
}

/** Change one exception, then refresh Ben's queue: a failure too, since a refund that failed may now be pending. */
export function useExceptionAction() {
  const client = useApiClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      key: 'resolveException' | 'reassignException';
      exceptionId: string;
      body: unknown;
    }) => client.post(input.key, { exceptionId: input.exceptionId }, input.body),
    onSettled: () => queries.invalidateQueries({ queryKey: ['deskExceptions'] }),
  });
}
