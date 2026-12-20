import {
  apiOutputs,
  apiResponseSchema,
  type ApiOutputRoute,
  type AuthCredentialsInput,
  type messageInput,
  type ModelConfiguration,
  fetchInterviewInput, importInterviewInput, updateInterviewMasteryInput, type InterviewMastery,
} from '@paochi/contracts';
import type { z } from 'zod';

export interface PaochiClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
}

export class PaochiApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'PaochiApiError';
    this.code = code;
    this.status = status;
  }
}

export class PaochiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultHeaders: Record<string, string>;

  constructor(options: PaochiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.defaultHeaders = options.headers ?? {};
  }

  private async request<R extends ApiOutputRoute>(
    routeKey: R,
    path: string,
    init?: RequestInit,
  ): Promise<z.infer<(typeof apiOutputs)[R]>> {
    const method = routeKey.startsWith('PATCH ')
      ? 'PATCH'
      : routeKey.startsWith('POST ')
      ? 'POST'
      : routeKey.startsWith('DELETE ')
        ? 'DELETE'
        : 'GET';
    const url = `${this.baseUrl}/api/v1/${path.replace(/^\/+/, '')}`;
    const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData;
    const res = await this.fetchImpl(url, {
      credentials: 'include',
      ...init,
      method,
      headers: {
        ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
        ...this.defaultHeaders,
        ...(init?.headers ?? {}),
      },
    });

    const json: unknown = await res.json();
    const envelope = apiResponseSchema(routeKey).parse(json);
    if (!envelope.ok) {
      throw new PaochiApiError(envelope.error.code, envelope.error.message, res.status);
    }
    return envelope.data as z.infer<(typeof apiOutputs)[R]>;
  }

  getHealth() {
    return this.request('GET system/health', 'system/health');
  }

  getAuthMe() {
    return this.request('GET auth/me', 'auth/me');
  }

  register(input: AuthCredentialsInput) {
    return this.request('POST auth/register', 'auth/register', {
      body: JSON.stringify(input),
    });
  }

  login(input: AuthCredentialsInput) {
    return this.request('POST auth/login', 'auth/login', {
      body: JSON.stringify(input),
    });
  }

  logout() {
    return this.request('POST auth/logout', 'auth/logout');
  }

  getState() {
    return this.request('GET system/state', 'system/state');
  }

  getPreference() {
    return this.request('GET preference', 'preference');
  }

  getResume() {
    return this.request('GET resume', 'resume');
  }

  configureModel(input: ModelConfiguration) {
    return this.request('POST system/model', 'system/model', {
      body: JSON.stringify(input),
    });
  }

  updatePreference(input: { promptText: string }) {
    return this.request('POST preference/update', 'preference/update', {
      body: JSON.stringify(input),
    });
  }

  updateResume(input: { content: string }) {
    return this.request('POST resume/update', 'resume/update', {
      body: JSON.stringify(input),
    });
  }

  sendMessage(input: Pick<z.input<typeof messageInput>,
    'text' | 'runtimeType' | 'modelSlug' | 'reasoningEffort'> & { sessionId?: string }) {
    return this.request('POST sessions/messages', 'sessions/messages', {
      body: JSON.stringify(input),
    });
  }

  listSyncEvents(after = 0) {
    return this.request('GET sync', `sync?after=${encodeURIComponent(String(after))}`);
  }

  listJobs(params?: { status?: 'ALL' | 'OPEN' | 'CLOSED'; keyword?: string; limit?: number; offset?: number }) {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.keyword) query.set('keyword', params.keyword);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return this.request('GET jobs', qs ? `jobs?${qs}` : 'jobs');
  }

  importJob(input: {
    title: string;
    company: string;
    text: string;
    url?: string;
    location?: string;
    salary?: string;
    status?: 'OPEN' | 'CLOSED';
  }) {
    return this.request('POST jobs/import', 'jobs/import', {
      body: JSON.stringify(input),
    });
  }

  listRecommendations() {
    return this.request('GET recommendations', 'recommendations');
  }

  dislikeRecommendations(input: { jobIds: string[]; reason?: string }) {
    return this.request('POST recommendations/dislike', 'recommendations/dislike', {
      body: JSON.stringify(input),
    });
  }

  getCruiseSettings() {
    return this.request('GET cruise/settings', 'cruise/settings');
  }

  updateCruiseSettings(
    input: Partial<{
      quietModeEnabled: boolean;
      quietStart: number;
      quietEnd: number;
      enabled: boolean;
      scheduledSearch: boolean;
      autoFilterLowMatch: boolean;
      prebuildResume: boolean;
      autoFollowUp: boolean;
    }>,
  ) {
    return this.request('POST cruise/settings', 'cruise/settings', {
      body: JSON.stringify(input),
    });
  }

  triggerCruise(reason?: string) {
    return this.request('POST cruise/trigger', 'cruise/trigger', {
      body: JSON.stringify(reason ? { reason } : {}),
    });
  }

  listResumes() {
    return this.request('GET resumes', 'resumes');
  }

  uploadResumeFile(file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return this.request('POST resumes/upload', 'resumes/upload', {
      body: formData,
    });
  }

  reorderResumes(orderedIds: string[]) {
    return this.request('POST resumes/reorder', 'resumes/reorder', {
      body: JSON.stringify({ orderedIds }),
    });
  }

  setPrimaryResume(id: string) {
    return this.request('POST resumes/:id/primary', `resumes/${encodeURIComponent(id)}/primary`);
  }

  deleteResume(id: string) {
    return this.request('DELETE resumes/:id', `resumes/${encodeURIComponent(id)}`);
  }

  compareResumes(resumeIds: [string, string]) {
    return this.request('POST resumes/compare', 'resumes/compare', {
      body: JSON.stringify({ resumeIds }),
    });
  }
  getInterviewBank() { return this.request('GET interviews', 'interviews'); }
  fetchInterviewCampaign(input: z.input<typeof fetchInterviewInput>) { return this.request('POST interviews/fetch','interviews/fetch',{body:JSON.stringify(input)}); }
  updateInterviewMastery(questionId:string, mastery:InterviewMastery) { const body=updateInterviewMasteryInput.parse({mastery}); return this.request('PATCH interviews/questions/:id/mastery',`interviews/questions/${encodeURIComponent(questionId)}/mastery`,{body:JSON.stringify(body)}); }
  importInterview(input:z.input<typeof importInterviewInput>) { return this.request('POST interviews/import','interviews/import',{body:JSON.stringify(input)}); }
}
