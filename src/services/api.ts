/**
 * SN Travels Agency — Frontend API Client
 * Clean REST communication with Node.js backend
 */

import {
  User,
  TrustedDevice,
  Client,
  ClientProfileDetails,
  CustomField,
  ClientEmailTemplate,
  Country,
  VisaType,
  VisaRequirementTag,
  VisaApplication,
  ApplicationDetail,
  Task,
  Comment,
  ActivityLog,
  DashboardMetrics,
  DatabaseStatus,
  ApplicationStatus,
  ScannedPassportData,
  Hotel,
  HotelRoom,
  HotelBooking,
  FollowUp,
  PurgeTargets,
  PurgePreviewResult,
  PurgeExecuteResult,
  PaginatedResponse,
  Invoice,
  InvoiceCatalogItem,
  InvoiceSettings,
  InvoiceItem,
  PublicSiteBootstrapResponse,
  PublicSiteSettings,
  PublicSitePage,
  PublicSiteHotel,
  PublicSiteRoom,
  PublicSiteFacility,
  PublicSiteGalleryItem,
  PublicSiteFaq,
  PublicWebsiteSnapshot,
  PublicSitePublicationLog,
} from '../types';

const API_BASE = '/api';
const CACHE_KEY_PREFIX = 'sn_api_cache_';
const BOOTSTRAP_CACHE_PREFIX = 'sn_bootstrap_v1_';
const DEFAULT_CACHE_TTL_MS = 60 * 1000; // 1 minute default TTL

export interface BootstrapPayload {
  dataVersion?: number;
  metrics: DashboardMetrics;
  clients: Client[];
  applications: VisaApplication[];
  tasks: Task[];
  hotels: Hotel[];
  hotelBookings: HotelBooking[];
  followUps: FollowUp[];
  visaTypes: VisaType[];
  countries: Country[];
  customFields: CustomField[];
  requirementTags?: VisaRequirementTag[];
  dbStatus?: DatabaseStatus;
  users?: User[];
}

interface CacheOptions extends RequestInit {
  skipCache?: boolean;
  cacheTtl?: number;
  suppressAuthError?: boolean;
}

function safeReadStorage(key: string): string | null {
  try {
    const val = window.localStorage.getItem(key);
    if (val) return val;
  } catch {
    // localStorage may be blocked by strict browser privacy shields (e.g. Brave)
  }
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage quota or shield blocks
  }
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

function safeRemoveStorage(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

class ApiService {
  private token: string | null = null;
  private currentUser: User | null = null;
  private authErrorListeners: Array<() => void> = [];

  constructor() {
    // Purge any legacy raw JWT token from browser storage; session auth relies on HttpOnly cookie + in-memory token
    safeRemoveStorage('sn_token');
    const savedUser = safeReadStorage('sn_user');
    if (savedUser) {
      try {
        this.currentUser = JSON.parse(savedUser);
        safeWriteStorage('sn_user', savedUser);
      } catch {
        this.currentUser = null;
        this.token = null;
        safeRemoveStorage('sn_user');
      }
    } else {
      this.currentUser = null;
      this.token = null;
    }
  }

  /**
   * Purge sessionStorage GET response cache
   */
  public clearCache(pattern?: string): void {
    try {
      if (typeof window === 'undefined' || !window.sessionStorage) return;
      const keysToRemove: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith(CACHE_KEY_PREFIX)) {
          if (!pattern || key.includes(pattern)) {
            keysToRemove.push(key);
          }
        }
      }
      keysToRemove.forEach((key) => sessionStorage.removeItem(key));
    } catch (e) {
      console.warn('[ApiService] Failed to clear sessionStorage cache:', e);
    }
  }

  private getCachedResponse<T>(_endpoint: string, _ttlMs: number = DEFAULT_CACHE_TTL_MS): T | null {
    // Client-side caching disabled for real-time live database synchronization
    return null;
  }

  private setCachedResponse<T>(_endpoint: string, _data: T): void {
    // Client-side caching disabled for real-time live database synchronization
  }

  onAuthError(callback: () => void) {
    this.authErrorListeners.push(callback);
    return () => {
      this.authErrorListeners = this.authErrorListeners.filter(cb => cb !== callback);
    };
  }

  getCurrentUser(): User | null {
    return this.currentUser;
  }

  getToken(): string | null {
    return this.token;
  }

  public getCachedBootstrap(userId: number): BootstrapPayload | null {
    try {
      const raw = safeReadStorage(`${BOOTSTRAP_CACHE_PREFIX}${userId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.data && typeof parsed.ts === 'number') {
        // Accept snapshot up to 24h old for instant stale-while-revalidate display
        if (Date.now() - parsed.ts < 24 * 60 * 60 * 1000) {
          return parsed.data as BootstrapPayload;
        }
      }
    } catch {
      // ignore corrupted cache
    }
    return null;
  }

  public saveCachedBootstrap(userId: number, data: BootstrapPayload): void {
    try {
      const serialized = JSON.stringify({ ts: Date.now(), data });
      // Guard storage quota: skip caching if payload exceeds 2MB
      if (serialized.length > 2 * 1024 * 1024) return;
      safeWriteStorage(`${BOOTSTRAP_CACHE_PREFIX}${userId}`, serialized);
    } catch {
      // ignore storage quota errors
    }
  }

  public clearCachedBootstrap(): void {
    try {
      for (const storage of [window.localStorage, window.sessionStorage]) {
        const toRemove: string[] = [];
        for (let i = 0; i < storage.length; i++) {
          const k = storage.key(i);
          if (k && k.startsWith(BOOTSTRAP_CACHE_PREFIX)) toRemove.push(k);
        }
        toRemove.forEach((k) => storage.removeItem(k));
      }
    } catch {
      // ignore
    }
  }

  setCurrentUser(user: User | null, token?: string) {
    const prevUserId = this.currentUser?.id;
    this.currentUser = user;
    this.clearCache();
    safeRemoveStorage('sn_token');
    if (user && token) {
      if (prevUserId && prevUserId !== user.id) {
        this.clearCachedBootstrap();
      }
      this.token = token;
      safeWriteStorage('sn_user', JSON.stringify(user));
    } else if (user) {
      safeWriteStorage('sn_user', JSON.stringify(user));
    } else {
      this.token = null;
      this.clearCachedBootstrap();
      safeRemoveStorage('sn_user');
    }
  }

  private async request<T>(endpoint: string, options: CacheOptions = {}): Promise<T> {
    const headers: Record<string, string> = {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
      ...(options.headers as Record<string, string>),
    };

    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    const { skipCache, cacheTtl, suppressAuthError, ...fetchOptions } = options;
    const method = (fetchOptions.method || 'GET').toUpperCase();
    const isIdempotentGet = method === 'GET';
    const isRetryableOnGateway = method === 'GET' || method === 'PUT';
    const maxAttempts = isRetryableOnGateway ? 2 : 1;
    const isLongOperation =
      endpoint.startsWith('/scan-passport') ||
      endpoint.startsWith('/db/sync') ||
      endpoint.startsWith('/db/restore');
    const timeoutMs = isLongOperation ? 60000 : 30000;

    let lastError: any = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = !fetchOptions.signal ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

      try {
        const response = await fetch(`${API_BASE}${endpoint}`, {
          cache: 'no-store',
          credentials: 'same-origin',
          ...fetchOptions,
          signal: fetchOptions.signal || controller?.signal,
          headers,
        });

        if (timer) clearTimeout(timer);

        const contentType = response.headers.get('content-type') || '';

        if (!response.ok) {
          // Retry once on transient gateway/server unavailable responses for idempotent GET/PUT requests
          if (
            isRetryableOnGateway &&
            attempt < maxAttempts &&
            (response.status === 502 || response.status === 503 || response.status === 504)
          ) {
            await new Promise((r) => setTimeout(r, 800));
            continue;
          }

          let errorMessage = 'An error occurred';
          let errorData: any = null;
          try {
            if (contentType.includes('application/json')) {
              errorData = await response.json();
              errorMessage = errorData.error || errorData.message || errorMessage;
            } else {
              const rawText = await response.text();
              errorMessage = rawText.slice(0, 200) || response.statusText || errorMessage;
            }
          } catch {
            errorMessage = response.statusText || errorMessage;
          }

          // If unauthorized on any protected endpoint, clear session and inform listeners
          if (
            response.status === 401 &&
            !suppressAuthError &&
            endpoint !== '/auth/login' &&
            endpoint !== '/auth/change-password' &&
            endpoint !== '/scan-passport'
          ) {
            this.setCurrentUser(null);
            this.authErrorListeners.forEach(cb => {
              try { cb(); } catch {}
            });
          }

          const error: any = new Error(errorMessage);
          error.status = response.status;
          error.data = errorData;
          throw error;
        }

        // Safety guard: ensure response is valid JSON before parsing
        if (!contentType.includes('application/json')) {
          const rawText = await response.text();
          if (rawText.trim().startsWith('<')) {
            throw new Error(`Server returned HTML instead of JSON for ${endpoint}. Please verify API routing.`);
          }
          try {
            return JSON.parse(rawText) as T;
          } catch {
            throw new Error(`Expected JSON from ${endpoint}, but received: ${rawText.slice(0, 100)}`);
          }
        }

        const data: T = await response.json();
        return data;
      } catch (err: any) {
        if (timer) clearTimeout(timer);
        lastError =
          err?.name === 'AbortError'
            ? new Error('Request timed out while waiting for server response. Please try again.')
            : err;

        // Retry once on transient network/timeout errors for GET requests
        if (isIdempotentGet && attempt < maxAttempts && !err?.status) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        throw lastError;
      }
    }

    throw lastError || new Error('Request failed');
  }

  // Auth
  async login(
    email: string,
    password: string,
    secretKey?: string,
    rememberDevice: boolean = true
  ): Promise<{ token: string; user: User; bootstrap?: BootstrapPayload; trusted_device_expires_at?: string | null }> {
    const res = await this.request<{
      token: string;
      user: User;
      bootstrap?: BootstrapPayload;
      trusted_device_expires_at?: string | null;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, secretKey, rememberDevice }),
    });
    this.setCurrentUser(res.user, res.token);
    if (res.bootstrap && res.user?.id) {
      this.saveCachedBootstrap(res.user.id, res.bootstrap);
    }
    return res;
  }

  async checkSecretLogin(key?: string): Promise<{ protected: boolean; valid: boolean; key?: string }> {
    const query = key ? `?key=${encodeURIComponent(key)}` : '';
    return this.request<{ protected: boolean; valid: boolean; key?: string }>(`/auth/secret-check${query}`);
  }

  async getSecretLoginSettings(): Promise<{ enabled: boolean; secretKey: string; loginPath: string }> {
    return this.request<{ enabled: boolean; secretKey: string; loginPath: string }>('/settings/secret-login-url');
  }

  async updateSecretLoginSettings(data: { enabled: boolean; secretKey: string }): Promise<{
    message: string;
    enabled: boolean;
    secretKey: string;
    loginPath: string;
  }> {
    return this.request<{
      message: string;
      enabled: boolean;
      secretKey: string;
      loginPath: string;
    }>('/settings/secret-login-url', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getMe(options?: { suppressAuthError?: boolean }): Promise<User> {
    const res = await this.request<{ user: User; token?: string }>('/auth/me', {
      suppressAuthError: options?.suppressAuthError,
    });
    this.currentUser = res.user;
    if (res.token) {
      this.token = res.token;
    }
    safeWriteStorage('sn_user', JSON.stringify(res.user));
    return res.user;
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<{ message: string }> {
    return this.request<{ message: string }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
  }

  async getTrustedDevices(): Promise<{ devices: TrustedDevice[]; ttl_days: number }> {
    return this.request<{ devices: TrustedDevice[]; ttl_days: number }>('/auth/trusted-devices');
  }

  async revokeTrustedDevice(id: number): Promise<{ message: string; removed_current: boolean }> {
    return this.request<{ message: string; removed_current: boolean }>(`/auth/trusted-devices/${id}`, {
      method: 'DELETE',
    });
  }

  async revokeOtherTrustedDevices(): Promise<{ message: string; revoked_count: number }> {
    return this.request<{ message: string; revoked_count: number }>('/auth/trusted-devices/revoke-others', {
      method: 'POST',
    });
  }

  async getSseTicket(): Promise<{ ticket: string }> {
    return this.request<{ ticket: string }>('/events/ticket', {
      method: 'POST',
      suppressAuthError: true,
    });
  }

  async logout() {
    // Clear local session & cached workspace immediately so subsequent requests or state never leak
    this.setCurrentUser(null);
    try {
      await fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
    } catch {
      // ignore network error during logout
    }
  }

  // Passport Scanner (100% Local In-Browser Execution - Zero AI, Zero Server Calls)
  async scanPassport(
    image: string,
    _mimeType?: string,
    _engine?: string,
    onStatusUpdate?: (status: string) => void
  ): Promise<ScannedPassportData> {
    const { scanPassportInBrowser } = await import('./clientPassportScanner');
    const browserResult = await scanPassportInBrowser(image, onStatusUpdate);
    if (browserResult && browserResult.passportNumber) {
      return { ...browserResult, confidenceScore: browserResult.confidenceScore || 100 };
    }
    throw new Error(
      'MRZ lines could not be isolated. Use the interactive Crop Tool to frame the bottom two lines of the passport.'
    );
  }

  // Clients
  async getClients(search?: string, country?: string): Promise<Client[]> {
    const params = new URLSearchParams();
    if (search) params.append('search', search);
    if (country) params.append('country', country);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request<Client[]>(`/clients${qs}`);
  }

  async getClientsPaginated(params?: {
    search?: string;
    country?: string;
    page?: number;
    limit?: number;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
  }): Promise<PaginatedResponse<Client>> {
    const q = new URLSearchParams();
    if (params?.search) q.append('search', params.search);
    if (params?.country) q.append('country', params.country);
    if (params?.page) q.append('page', String(params.page));
    if (params?.limit) q.append('limit', String(params.limit));
    if (params?.sortBy) q.append('sortBy', params.sortBy);
    if (params?.sortOrder) q.append('sortOrder', params.sortOrder);
    const qs = q.toString() ? `?${q.toString()}` : '';
    return this.request<PaginatedResponse<Client>>(`/clients${qs}`);
  }

  async getClientById(id: number | string): Promise<ClientProfileDetails> {
    return this.request<ClientProfileDetails>(`/clients/${id}`);
  }

  async checkDuplicateClient(passportNumber: string, fullName?: string): Promise<{
    has_duplicate: boolean;
    matches: Array<{ id: number; client_id: string; full_name: string; passport_number: string; country: string }>;
  }> {
    return this.request('/clients/check-duplicate', {
      method: 'POST',
      body: JSON.stringify({ passport_number: passportNumber, full_name: fullName }),
    });
  }

  async getNextClientSerial(): Promise<{ next_serial_number: number; next_client_id: string; last_serial_number: number }> {
    return this.request('/clients/next-serial');
  }

  async createClient(data: {
    client_id?: string;
    full_name: string;
    passport_number: string;
    country: string;
    phone?: string;
    whatsapp?: string;
    email?: string;
    date_of_birth?: string;
    address?: string;
    occupation?: string;
    notes?: string;
    google_drive_url?: string;
    photo_url?: string;
    ignore_duplicate?: boolean;
    custom_fields?: Record<number, string>;
  }): Promise<Client> {
    return this.request<Client>('/clients', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateClient(id: number, data: Partial<Client> & { custom_fields?: Record<number, string> }): Promise<Client> {
    return this.request<Client>(`/clients/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteClient(id: number): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/clients/${id}`, {
      method: 'DELETE',
    });
  }

  // Applications
  async getApplications(filters?: { status?: string; visa_type_id?: number; staff_id?: number; search?: string }): Promise<VisaApplication[]> {
    const params = new URLSearchParams();
    if (filters?.status) params.append('status', filters.status);
    if (filters?.visa_type_id) params.append('visa_type_id', String(filters.visa_type_id));
    if (filters?.staff_id) params.append('staff_id', String(filters.staff_id));
    if (filters?.search) params.append('search', filters.search);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request<VisaApplication[]>(`/applications${qs}`);
  }

  async getApplicationsPaginated(params?: {
    search?: string;
    status?: string;
    visa_type_id?: number;
    staff_id?: number;
    page?: number;
    limit?: number;
  }): Promise<PaginatedResponse<VisaApplication>> {
    const q = new URLSearchParams();
    if (params?.search) q.append('search', params.search);
    if (params?.status) q.append('status', params.status);
    if (params?.visa_type_id) q.append('visa_type_id', String(params.visa_type_id));
    if (params?.staff_id) q.append('staff_id', String(params.staff_id));
    if (params?.page) q.append('page', String(params.page));
    if (params?.limit) q.append('limit', String(params.limit));
    const qs = q.toString() ? `?${q.toString()}` : '';
    return this.request<PaginatedResponse<VisaApplication>>(`/applications${qs}`);
  }

  async getApplicationById(id: number | string): Promise<ApplicationDetail> {
    return this.request<ApplicationDetail>(`/applications/${id}`);
  }

  async createApplication(data: {
    client_id: number;
    visa_type_id: number;
    status?: ApplicationStatus;
    delivery_date?: string;
    notes?: string;
    assigned_user_id?: number;
  }): Promise<VisaApplication> {
    return this.request<VisaApplication>('/applications', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateApplicationStatus(
    id: number,
    status: ApplicationStatus,
    deliveryDate?: string | null,
    notes?: string
  ): Promise<VisaApplication> {
    return this.request<VisaApplication>(`/applications/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, delivery_date: deliveryDate, notes }),
    });
  }

  async batchUpdateApplicationStatus(
    applicationIds: number[],
    status: ApplicationStatus,
    deliveryDate?: string | null,
    notes?: string
  ): Promise<{ message: string; count: number }> {
    return this.request<{ message: string; count: number }>('/applications/batch-status', {
      method: 'PATCH',
      body: JSON.stringify({ applicationIds, status, deliveryDate, notes }),
    });
  }

  async updateApplication(id: number, data: Partial<VisaApplication>): Promise<VisaApplication> {
    return this.request<VisaApplication>(`/applications/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteApplication(id: number): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/applications/${id}`, {
      method: 'DELETE',
    });
  }

  // Tasks
  async getTasks(filters?: { status?: string; priority?: string; user_id?: number; client_id?: number; due_date?: string }): Promise<Task[]> {
    const params = new URLSearchParams();
    if (filters?.status) params.append('status', filters.status);
    if (filters?.priority) params.append('priority', filters.priority);
    if (filters?.user_id) params.append('user_id', String(filters.user_id));
    if (filters?.client_id) params.append('client_id', String(filters.client_id));
    if (filters?.due_date) params.append('due_date', filters.due_date);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request<Task[]>(`/tasks${qs}`);
  }

  async createTask(data: {
    title: string;
    description?: string;
    client_id?: number | null;
    application_id?: number | null;
    assigned_user_id?: number | null;
    due_date: string;
    priority?: string;
  }): Promise<Task> {
    return this.request<Task>('/tasks', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateTask(id: number, data: Partial<Task>): Promise<Task> {
    return this.request<Task>(`/tasks/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async toggleTaskStatus(id: number): Promise<Task> {
    return this.request<Task>(`/tasks/${id}/toggle`, {
      method: 'PATCH',
    });
  }

  async deleteTask(id: number): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/tasks/${id}`, {
      method: 'DELETE',
    });
  }

  // Calendar
  async getCalendarTasks(): Promise<Task[]> {
    return this.request<Task[]>('/calendar');
  }

  // Comments
  async getComments(clientId: number, applicationId?: number): Promise<Comment[]> {
    const params = new URLSearchParams({ client_id: String(clientId) });
    if (applicationId) params.append('application_id', String(applicationId));
    return this.request<Comment[]>(`/comments?${params.toString()}`);
  }

  async addComment(clientId: number, message: string, applicationId?: number | null): Promise<Comment> {
    return this.request<Comment>('/comments', {
      method: 'POST',
      body: JSON.stringify({ client_id: clientId, message, application_id: applicationId }),
    });
  }

  async updateComment(id: number, message: string): Promise<Comment> {
    return this.request<Comment>(`/comments/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ message }),
    });
  }

  async deleteComment(id: number): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/comments/${id}`, {
      method: 'DELETE',
    });
  }

  // Custom Fields (Super Admin)
  async getCustomFields(activeOnly = false): Promise<CustomField[]> {
    return this.request<CustomField[]>(`/custom-fields${activeOnly ? '?active_only=true' : ''}`);
  }

  async createCustomField(data: Partial<CustomField>): Promise<CustomField> {
    return this.request<CustomField>('/custom-fields', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateCustomField(id: number, data: Partial<CustomField>): Promise<CustomField> {
    return this.request<CustomField>(`/custom-fields/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteCustomField(id: number): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/custom-fields/${id}`, {
      method: 'DELETE',
    });
  }

  // Client Email Text Templates
  async getEmailTemplates(activeOnly = false): Promise<ClientEmailTemplate[]> {
    return this.request<ClientEmailTemplate[]>(`/email-templates${activeOnly ? '?active_only=true' : ''}`);
  }

  async createEmailTemplate(data: {
    name: string;
    category?: string;
    subject?: string;
    body: string;
    is_active?: number;
  }): Promise<ClientEmailTemplate> {
    return this.request<ClientEmailTemplate>('/email-templates', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateEmailTemplate(id: number, data: Partial<ClientEmailTemplate>): Promise<ClientEmailTemplate> {
    return this.request<ClientEmailTemplate>(`/email-templates/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteEmailTemplate(id: number): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/email-templates/${id}`, {
      method: 'DELETE',
    });
  }

  // Visa Types (Super Admin)
  async getVisaTypes(activeOnly = false): Promise<VisaType[]> {
    return this.request<VisaType[]>(`/visa-types${activeOnly ? '?active_only=true' : ''}`);
  }

  async createVisaType(data: { name: string; description?: string }): Promise<VisaType> {
    return this.request<VisaType>('/visa-types', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateVisaType(id: number, data: Partial<VisaType>): Promise<VisaType> {
    return this.request<VisaType>(`/visa-types/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteVisaType(id: number): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/visa-types/${id}`, {
      method: 'DELETE',
    });
  }

  async reorderVisaTypes(orderedIds: number[]): Promise<VisaType[]> {
    return this.request<VisaType[]>('/visa-types/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ordered_ids: orderedIds }),
    });
  }

  // Countries
  async getCountries(activeOnly = false): Promise<Country[]> {
    return this.request<Country[]>(`/countries${activeOnly ? '?active_only=true' : ''}`);
  }

  async createCountry(data: { name: string; code?: string }): Promise<Country> {
    return this.request<Country>('/countries', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateCountry(id: number, data: Partial<Country>): Promise<Country> {
    return this.request<Country>(`/countries/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteCountry(id: number): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/countries/${id}`, {
      method: 'DELETE',
    });
  }

  // Custom Reminder Tags (Visa / Nationality Requirement Rules)
  async getRequirementTags(activeOnly = false): Promise<VisaRequirementTag[]> {
    return this.request<VisaRequirementTag[]>(`/requirement-tags${activeOnly ? '?active_only=true' : ''}`);
  }

  async createRequirementTag(data: {
    tag_label: string;
    description?: string | null;
    countries?: string[];
    visa_type_ids?: number[];
    visa_keywords?: string[];
    color_theme?: VisaRequirementTag['color_theme'];
    is_active?: number;
  }): Promise<VisaRequirementTag> {
    return this.request<VisaRequirementTag>('/requirement-tags', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateRequirementTag(id: number, data: Partial<VisaRequirementTag>): Promise<VisaRequirementTag> {
    return this.request<VisaRequirementTag>(`/requirement-tags/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteRequirementTag(id: number): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/requirement-tags/${id}`, {
      method: 'DELETE',
    });
  }

  // Users (Super Admin)
  async getUsers(): Promise<User[]> {
    return this.request<User[]>('/users');
  }

  async createUser(data: { name: string; email: string; password: string; role: string }): Promise<User> {
    return this.request<User>('/users', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateUser(id: number, data: Partial<User & { password?: string; is_active?: number }>): Promise<User> {
    return this.request<User>(`/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteUser(id: number): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/users/${id}`, {
      method: 'DELETE',
    });
  }

  // Unified Bootstrap & Dashboard
  async getBootstrapData(): Promise<BootstrapPayload> {
    const data = await this.request<BootstrapPayload>('/bootstrap');
    if (data && this.currentUser?.id) {
      this.saveCachedBootstrap(this.currentUser.id, data);
    }
    return data;
  }

  async getDashboardMetrics(): Promise<DashboardMetrics> {
    return this.request<DashboardMetrics>('/dashboard');
  }

  async getActivityLogs(limit = 20): Promise<ActivityLog[]> {
    return this.request<ActivityLog[]>(`/activity?limit=${limit}`);
  }

  // Database Status
  async getDbStatus(): Promise<DatabaseStatus> {
    return this.request<DatabaseStatus>('/db/status');
  }

  // --------------------------------------------------------------------------
  // Hotels & Rooms
  // --------------------------------------------------------------------------
  async getHotels(activeOnly = false): Promise<Hotel[]> {
    return this.request<Hotel[]>(`/hotels${activeOnly ? '?active_only=true' : ''}`);
  }

  async getHotelById(id: number): Promise<Hotel> {
    return this.request<Hotel>(`/hotels/${id}`);
  }

  async createHotel(data: {
    name: string;
    city?: string;
    address?: string;
    star_rating?: number;
    phone?: string;
    email?: string;
    notes?: string;
  }): Promise<Hotel> {
    return this.request<Hotel>('/hotels', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateHotel(id: number, data: Partial<Hotel>): Promise<Hotel> {
    return this.request<Hotel>(`/hotels/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteHotel(id: number): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(`/hotels/${id}`, {
      method: 'DELETE',
    });
  }

  async getHotelRooms(hotelId: number, activeOnly = false): Promise<HotelRoom[]> {
    return this.request<HotelRoom[]>(`/hotels/${hotelId}/rooms${activeOnly ? '?active_only=true' : ''}`);
  }

  async createHotelRoom(hotelId: number, data: {
    name: string;
    price_per_night?: number;
    currency?: string;
    capacity?: number;
    description?: string;
  }): Promise<HotelRoom> {
    return this.request<HotelRoom>(`/hotels/${hotelId}/rooms`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateHotelRoom(id: number, data: Partial<HotelRoom>): Promise<HotelRoom> {
    return this.request<HotelRoom>(`/hotel-rooms/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteHotelRoom(id: number): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(`/hotel-rooms/${id}`, {
      method: 'DELETE',
    });
  }

  // --------------------------------------------------------------------------
  // Hotel Bookings & Customer Assignments
  // --------------------------------------------------------------------------
  async getHotelBookings(params?: {
    client_id?: number;
    hotel_id?: number;
    status?: string;
    search?: string;
  }): Promise<HotelBooking[]> {
    const q = new URLSearchParams();
    if (params?.client_id) q.append('client_id', String(params.client_id));
    if (params?.hotel_id) q.append('hotel_id', String(params.hotel_id));
    if (params?.status) q.append('status', params.status);
    if (params?.search) q.append('search', params.search);
    const qs = q.toString() ? `?${q.toString()}` : '';
    return this.request<HotelBooking[]>(`/hotel-bookings${qs}`);
  }

  async getHotelBookingById(id: number): Promise<HotelBooking> {
    return this.request<HotelBooking>(`/hotel-bookings/${id}`);
  }

  async createHotelBooking(data: {
    client_id: number;
    additional_client_ids?: number[] | null;
    hotel_id: number;
    room_type_id?: number | null;
    room_type_name?: string | null;
    check_in_date: string;
    check_out_date: string;
    guest_count?: number;
    room_count?: number;
    status?: 'Confirmed' | 'Checked In' | 'Checked Out' | 'Cancelled';
    comment?: string | null;
    special_requests?: string | null;
    total_price?: number | null;
    price_details?: string | null;
    stay_segments?: Array<{
      id?: string;
      hotel_id: number;
      hotel_name?: string;
      hotel_city?: string | null;
      room_type_id?: number | null;
      room_type_name?: string | null;
      check_in_date: string;
      check_out_date: string;
      price?: string | null;
      note?: string | null;
    }> | null;
    currency?: string;
  }): Promise<HotelBooking> {
    return this.request<HotelBooking>('/hotel-bookings', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateHotelBooking(id: number, data: Partial<HotelBooking>): Promise<HotelBooking> {
    return this.request<HotelBooking>(`/hotel-bookings/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteHotelBooking(id: number): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(`/hotel-bookings/${id}`, {
      method: 'DELETE',
    });
  }

  async batchDeleteHotelBookings(bookingIds: number[]): Promise<{ success: boolean; deletedCount: number; message: string }> {
    return this.request<{ success: boolean; deletedCount: number; message: string }>('/hotel-bookings/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ bookingIds }),
    });
  }

  // --------------------------------------------------------------------------
  // Recurring Visa Follow-up System
  // --------------------------------------------------------------------------
  async getFollowUps(params?: {
    client_id?: number;
    status?: string;
    cadence?: string;
    search?: string;
  }): Promise<FollowUp[]> {
    const q = new URLSearchParams();
    if (params?.client_id) q.append('client_id', String(params.client_id));
    if (params?.status) q.append('status', params.status);
    if (params?.cadence) q.append('cadence', params.cadence);
    if (params?.search) q.append('search', params.search);

    const queryString = q.toString() ? `?${q.toString()}` : '';
    return this.request<FollowUp[]>(`/follow-ups${queryString}`);
  }

  async getFollowUp(id: number): Promise<FollowUp> {
    return this.request<FollowUp>(`/follow-ups/${id}`);
  }

  async createFollowUp(data: {
    client_id: number;
    title?: string;
    reason: string;
    channel?: string;
    cadence?: string;
    due_date: string;
    notes?: string | null;
    message_template?: string | null;
    priority?: string;
    assigned_user_id?: number | null;
  }): Promise<FollowUp> {
    return this.request<FollowUp>('/follow-ups', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateFollowUp(id: number, data: Partial<FollowUp>): Promise<FollowUp> {
    return this.request<FollowUp>(`/follow-ups/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async completeFollowUp(id: number, data?: {
    completed_notes?: string;
    schedule_next?: boolean;
    next_cadence?: string;
    next_due_date?: string;
  }): Promise<{ completed_follow_up: FollowUp; next_follow_up?: FollowUp | null }> {
    return this.request<{ completed_follow_up: FollowUp; next_follow_up?: FollowUp | null }>(`/follow-ups/${id}/complete`, {
      method: 'POST',
      body: JSON.stringify(data || {}),
    });
  }

  async deleteFollowUp(id: number): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(`/follow-ups/${id}`, {
      method: 'DELETE',
    });
  }

  // --------------------------------------------------------------------------
  // Data Cleanup & Historical Purge (Preserves Client Profiles)
  // --------------------------------------------------------------------------
  async previewDataCleanup(options: {
    startDate?: string;
    endDate?: string;
    targets: PurgeTargets;
  }): Promise<PurgePreviewResult> {
    return this.request<PurgePreviewResult>('/data-cleanup/preview', {
      method: 'POST',
      body: JSON.stringify(options),
    });
  }

  async purgeHistoricalData(options: {
    startDate?: string;
    endDate?: string;
    targets: PurgeTargets;
    confirmation: string;
  }): Promise<PurgeExecuteResult> {
    return this.request<PurgeExecuteResult>('/data-cleanup/purge', {
      method: 'POST',
      body: JSON.stringify(options),
    });
  }

  // --------------------------------------------------------------------------
  // 1-Click Database SQL Backup & Restore
  // --------------------------------------------------------------------------
  async downloadSqlBackup(): Promise<Blob> {
    const headers: Record<string, string> = {};
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    const response = await fetch('/api/db/backup', { headers });
    if (!response.ok) {
      let msg = 'Failed to download database backup';
      try {
        const err = await response.json();
        msg = err.error || msg;
      } catch {}
      throw new Error(msg);
    }
    return response.blob();
  }

  async restoreSqlBackup(dumpContent: string): Promise<{ message: string; restored: any }> {
    return this.request('/db/restore', {
      method: 'POST',
      body: JSON.stringify({ dumpContent }),
    });
  }

  // --------------------------------------------------------------------------
  // Invoice Branding & Settings
  // --------------------------------------------------------------------------
  async getInvoiceSettings(): Promise<InvoiceSettings> {
    return this.request<InvoiceSettings>('/invoice-settings');
  }

  async updateInvoiceSettings(data: Partial<InvoiceSettings>): Promise<InvoiceSettings> {
    return this.request<InvoiceSettings>('/invoice-settings', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  // --------------------------------------------------------------------------
  // Configurable Invoice Fields & Catalog
  // --------------------------------------------------------------------------
  async getInvoiceCatalog(activeOnly = false): Promise<InvoiceCatalogItem[]> {
    return this.request<InvoiceCatalogItem[]>(`/invoice-catalog${activeOnly ? '?active_only=true' : ''}`);
  }

  async createInvoiceCatalogItem(data: {
    name: string;
    description?: string;
    default_unit_price: number;
    category?: string;
    is_active?: number;
    display_order?: number;
  }): Promise<InvoiceCatalogItem> {
    return this.request<InvoiceCatalogItem>('/invoice-catalog', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateInvoiceCatalogItem(id: number, data: Partial<InvoiceCatalogItem>): Promise<InvoiceCatalogItem> {
    return this.request<InvoiceCatalogItem>(`/invoice-catalog/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async reorderInvoiceCatalog(orderedIds: number[]): Promise<InvoiceCatalogItem[]> {
    return this.request<InvoiceCatalogItem[]>('/invoice-catalog/reorder', {
      method: 'PUT',
      body: JSON.stringify({ orderedIds }),
    });
  }

  async deleteInvoiceCatalogItem(id: number): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/invoice-catalog/${id}`, {
      method: 'DELETE',
    });
  }

  // --------------------------------------------------------------------------
  // Customer Invoices
  // --------------------------------------------------------------------------
  async getInvoices(filters?: { clientId?: number; status?: string; search?: string }): Promise<Invoice[]> {
    const params = new URLSearchParams();
    if (filters?.clientId) params.append('client_id', String(filters.clientId));
    if (filters?.status && filters.status !== 'all') params.append('status', filters.status);
    if (filters?.search) params.append('search', filters.search);
    const query = params.toString() ? `?${params.toString()}` : '';
    return this.request<Invoice[]>(`/invoices${query}`);
  }

  async getInvoice(id: number): Promise<Invoice> {
    return this.request<Invoice>(`/invoices/${id}`);
  }

  async createInvoice(data: {
    client_id: number;
    invoice_number?: string;
    issue_date?: string;
    due_date?: string;
    status?: string;
    payment_method?: string;
    currency?: string;
    subtotal?: number;
    discount?: number;
    tax_rate?: number;
    paid_amount?: number;
    notes?: string;
    items: Array<{
      catalog_item_id?: number | null;
      description: string;
      quantity: number;
      unit_price: number;
    }>;
  }): Promise<Invoice> {
    return this.request<Invoice>('/invoices', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateInvoice(id: number, data: Partial<Omit<Invoice, 'items'>> & {
    items?: Array<{
      catalog_item_id?: number | null;
      description: string;
      quantity: number;
      unit_price: number;
      total?: number;
    }>;
  }): Promise<Invoice> {
    return this.request<Invoice>(`/invoices/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteInvoice(id: number): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/invoices/${id}`, {
      method: 'DELETE',
    });
  }

  // --------------------------------------------------------------------------
  // Public Hotel Website CMS (Admin / Super Admin)
  // --------------------------------------------------------------------------
  async getPublicSiteBootstrap(): Promise<PublicSiteBootstrapResponse> {
    return this.request<PublicSiteBootstrapResponse>('/public-site/admin/bootstrap', {
      skipCache: true,
    });
  }

  async getPublicSitePreviewSnapshot(): Promise<{ snapshot: PublicWebsiteSnapshot }> {
    return this.request<{ snapshot: PublicWebsiteSnapshot }>('/public-site/admin/preview-snapshot', {
      skipCache: true,
    });
  }

  async updatePublicSiteSettings(data: Partial<PublicSiteSettings>): Promise<PublicSiteSettings> {
    return this.request<PublicSiteSettings>('/public-site/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async resolveGoogleShareLink(url: string): Promise<{
    original_url: string;
    resolved_url: string;
    proxy_url: string;
    file_id: string | null;
    source_type: 'google_drive' | 'google_drive_folder' | 'google_photos' | 'google_images' | 'direct_url';
    accessible: boolean;
    gallery_urls: string[];
    message: string;
  }> {
    return this.request('/public-site/admin/resolve-google-link', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
  }

  async updatePublicSitePage(slug: string, data: Partial<PublicSitePage>): Promise<PublicSitePage> {
    return this.request<PublicSitePage>(`/public-site/admin/pages/${encodeURIComponent(slug)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async syncPublicSiteHotelsFromCrm(): Promise<{
    hotels_added: number;
    hotels_updated: number;
    rooms_added: number;
    total_public_hotels: number;
  }> {
    return this.request('/public-site/admin/hotels/sync-from-crm', {
      method: 'POST',
    });
  }

  async createPublicSiteHotel(data: Partial<PublicSiteHotel>): Promise<PublicSiteHotel> {
    return this.request<PublicSiteHotel>('/public-site/admin/hotels', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updatePublicSiteHotel(id: number, data: Partial<PublicSiteHotel>): Promise<PublicSiteHotel> {
    return this.request<PublicSiteHotel>(`/public-site/admin/hotels/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async reorderPublicSiteHotels(orderedIds: number[]): Promise<PublicSiteHotel[]> {
    return this.request<PublicSiteHotel[]>('/public-site/admin/hotels-reorder', {
      method: 'PUT',
      body: JSON.stringify({ orderedIds }),
    });
  }

  async deletePublicSiteHotel(id: number): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/public-site/admin/hotels/${id}`, {
      method: 'DELETE',
    });
  }

  async createPublicSiteRoom(data: Partial<PublicSiteRoom>): Promise<PublicSiteRoom> {
    return this.request<PublicSiteRoom>('/public-site/admin/rooms', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updatePublicSiteRoom(id: number, data: Partial<PublicSiteRoom>): Promise<PublicSiteRoom> {
    return this.request<PublicSiteRoom>(`/public-site/admin/rooms/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async reorderPublicSiteRooms(orderedIds: number[]): Promise<PublicSiteRoom[]> {
    return this.request<PublicSiteRoom[]>('/public-site/admin/rooms-reorder', {
      method: 'PUT',
      body: JSON.stringify({ orderedIds }),
    });
  }

  async deletePublicSiteRoom(id: number): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/public-site/admin/rooms/${id}`, {
      method: 'DELETE',
    });
  }

  async createPublicSiteFacility(data: Partial<PublicSiteFacility>): Promise<PublicSiteFacility> {
    return this.request<PublicSiteFacility>('/public-site/admin/facilities', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updatePublicSiteFacility(id: number, data: Partial<PublicSiteFacility>): Promise<PublicSiteFacility> {
    return this.request<PublicSiteFacility>(`/public-site/admin/facilities/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async reorderPublicSiteFacilities(orderedIds: number[]): Promise<PublicSiteFacility[]> {
    return this.request<PublicSiteFacility[]>('/public-site/admin/facilities-reorder', {
      method: 'PUT',
      body: JSON.stringify({ orderedIds }),
    });
  }

  async deletePublicSiteFacility(id: number): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/public-site/admin/facilities/${id}`, {
      method: 'DELETE',
    });
  }

  async createPublicSiteGalleryItem(data: Partial<PublicSiteGalleryItem>): Promise<PublicSiteGalleryItem> {
    return this.request<PublicSiteGalleryItem>('/public-site/admin/gallery', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updatePublicSiteGalleryItem(id: number, data: Partial<PublicSiteGalleryItem>): Promise<PublicSiteGalleryItem> {
    return this.request<PublicSiteGalleryItem>(`/public-site/admin/gallery/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async reorderPublicSiteGallery(orderedIds: number[]): Promise<PublicSiteGalleryItem[]> {
    return this.request<PublicSiteGalleryItem[]>('/public-site/admin/gallery-reorder', {
      method: 'PUT',
      body: JSON.stringify({ orderedIds }),
    });
  }

  async deletePublicSiteGalleryItem(id: number): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/public-site/admin/gallery/${id}`, {
      method: 'DELETE',
    });
  }

  async createPublicSiteFaq(data: Partial<PublicSiteFaq>): Promise<PublicSiteFaq> {
    return this.request<PublicSiteFaq>('/public-site/admin/faqs', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updatePublicSiteFaq(id: number, data: Partial<PublicSiteFaq>): Promise<PublicSiteFaq> {
    return this.request<PublicSiteFaq>(`/public-site/admin/faqs/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async reorderPublicSiteFaqs(orderedIds: number[]): Promise<PublicSiteFaq[]> {
    return this.request<PublicSiteFaq[]>('/public-site/admin/faqs-reorder', {
      method: 'PUT',
      body: JSON.stringify({ orderedIds }),
    });
  }

  async deletePublicSiteFaq(id: number): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>(`/public-site/admin/faqs/${id}`, {
      method: 'DELETE',
    });
  }

  async publishPublicWebsite(notes?: string): Promise<{
    publication: PublicSitePublicationLog;
    snapshot: PublicWebsiteSnapshot;
    message: string;
  }> {
    return this.request('/public-site/admin/publish', {
      method: 'POST',
      body: JSON.stringify({ notes }),
    });
  }

  async verifyPublicWebsiteDeployment(publicationId: number): Promise<{
    verified: boolean;
    publication: PublicSitePublicationLog | null;
    message: string;
  }> {
    return this.request(`/public-site/admin/verify-deployment/${publicationId}`, {
      method: 'POST',
    });
  }
}

export const api = new ApiService();

