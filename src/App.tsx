/**
 * SN Travels Agency — China Visa Client Management System
 * Company: SN Travels Agency (sn-travelsagency.com)
 * Internal Staff Portal for Clients, Applications, Tasks, Calendar, and Roles.
 */

import React, { useState, useEffect, useRef } from 'react';
import { Header } from './components/Header';
import { Sidebar, NavTab } from './components/Sidebar';
import { DashboardView } from './pages/DashboardView';
import { LoginView } from './pages/LoginView';

// High-Performance Code Splitting: Lazy-load secondary views, modals, & heavy OCR tools
const ClientsView = React.lazy(() => import('./pages/ClientsView').then(m => ({ default: m.ClientsView })));
const ClientProfileView = React.lazy(() => import('./pages/ClientProfileView').then(m => ({ default: m.ClientProfileView })));
const ApplicationsView = React.lazy(() => import('./pages/ApplicationsView').then(m => ({ default: m.ApplicationsView })));
const HotelsView = React.lazy(() => import('./pages/HotelsView').then(m => ({ default: m.HotelsView })));
const FollowUpsView = React.lazy(() => import('./pages/FollowUpsView').then(m => ({ default: m.FollowUpsView })));
const InvoicesView = React.lazy(() => import('./pages/InvoicesView').then(m => ({ default: m.InvoicesView })));
const CalendarView = React.lazy(() => import('./pages/CalendarView').then(m => ({ default: m.CalendarView })));
const TasksView = React.lazy(() => import('./pages/TasksView').then(m => ({ default: m.TasksView })));
const PublicWebsiteManagementView = React.lazy(() => import('./pages/PublicWebsiteManagementView').then(m => ({ default: m.PublicWebsiteManagementView })));
const SettingsView = React.lazy(() => import('./pages/SettingsView').then(m => ({ default: m.SettingsView })));
const NotFoundPage = React.lazy(() => import('./pages/NotFoundPage').then(m => ({ default: m.NotFoundPage })));
const CreateClientModal = React.lazy(() => import('./components/CreateClientModal').then(m => ({ default: m.CreateClientModal })));
const NewApplicationModal = React.lazy(() => import('./components/NewApplicationModal').then(m => ({ default: m.NewApplicationModal })));
const ApplicationStatusModal = React.lazy(() => import('./components/ApplicationStatusModal').then(m => ({ default: m.ApplicationStatusModal })));
const NewTaskModal = React.lazy(() => import('./components/NewTaskModal').then(m => ({ default: m.NewTaskModal })));
const ChangePasswordModal = React.lazy(() => import('./components/ChangePasswordModal').then(m => ({ default: m.ChangePasswordModal })));
const TrustedDevicesModal = React.lazy(() => import('./components/TrustedDevicesModal').then(m => ({ default: m.TrustedDevicesModal })));
const CommandPalette = React.lazy(() => import('./components/CommandPalette').then(m => ({ default: m.CommandPalette })));
const CreateFollowUpModal = React.lazy(() => import('./components/CreateFollowUpModal').then(m => ({ default: m.CreateFollowUpModal })));
const PassportScannerModal = React.lazy(() => import('./components/PassportScannerModal').then(m => ({ default: m.PassportScannerModal })));
const DatabaseModal = React.lazy(() => import('./components/DatabaseModal').then(m => ({ default: m.DatabaseModal })));
const ReturnStatusWarningModal = React.lazy(() => import('./components/ReturnStatusWarningModal').then(m => ({ default: m.ReturnStatusWarningModal })));
import { AlertTriangle, X, RotateCcw } from 'lucide-react';
import { api, BootstrapPayload } from './services/api';
import { getLocalDateString } from './utils/date';
import {
  Client,
  VisaApplication,
  ApplicationStatus,
  Task,
  VisaType,
  User,
  DashboardMetrics,
  DatabaseStatus,
  ScannedPassportData,
  Hotel,
  HotelBooking,
  FollowUp,
  VisaRequirementTag,
} from './types';

const ViewLoadingSkeleton: React.FC = () => (
  <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6 animate-pulse">
    <div className="flex items-center justify-between">
      <div className="space-y-2">
        <div className="h-7 w-48 bg-slate-200 rounded-lg"></div>
        <div className="h-4 w-72 bg-slate-100 rounded-md"></div>
      </div>
      <div className="h-10 w-32 bg-slate-200 rounded-xl"></div>
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <div className="h-28 bg-slate-100 rounded-2xl border border-slate-200/60"></div>
      <div className="h-28 bg-slate-100 rounded-2xl border border-slate-200/60"></div>
      <div className="h-28 bg-slate-100 rounded-2xl border border-slate-200/60"></div>
    </div>
    <div className="h-96 bg-white rounded-2xl border border-slate-200/70 p-6 space-y-4">
      <div className="h-6 w-36 bg-slate-200 rounded"></div>
      <div className="space-y-3 pt-2">
        <div className="h-12 bg-slate-50 rounded-xl"></div>
        <div className="h-12 bg-slate-50 rounded-xl"></div>
        <div className="h-12 bg-slate-50 rounded-xl"></div>
      </div>
    </div>
  </div>
);

export default function App() {
  // Navigation & View State
  const [currentTab, setCurrentTab] = useState<NavTab>('dashboard');
  const [settingsTab, setSettingsTab] = useState<'fields' | 'visatypes' | 'countries' | 'tags' | 'hotels' | 'invoices' | 'users' | 'cleanup' | 'security'>('fields');
  const [selectedClientId, setSelectedClientId] = useState<number | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('sn_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [globalSearch, setGlobalSearch] = useState('');

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('sn_sidebar_collapsed', String(next));
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  // Global keyboard shortcut: Ctrl+B / Cmd+B toggles desktop sidebar minimize/expand
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        toggleSidebarCollapsed();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Secret Login URL & Gatekeeper State
  const [secretGateChecking, setSecretGateChecking] = useState(!Boolean(api.getCurrentUser()));
  const [secretGatePassed, setSecretGatePassed] = useState(false);
  const [verifiedSecretKey, setVerifiedSecretKey] = useState<string | null>(null);

  // Modals State
  const [createClientModalOpen, setCreateClientModalOpen] = useState(false);
  const [passportScannerModalOpen, setPassportScannerModalOpen] = useState(false);
  const [scannedPassportData, setScannedPassportData] = useState<ScannedPassportData | null>(null);
  const [newAppModalOpen, setNewAppModalOpen] = useState(false);
  const [newAppClientInfo, setNewAppClientInfo] = useState<{ id?: number; name?: string }>({});
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [statusTargetApp, setStatusTargetApp] = useState<VisaApplication | null>(null);
  const [newTaskModalOpen, setNewTaskModalOpen] = useState(false);
  const [newTaskClientInfo, setNewTaskClientInfo] = useState<{ id?: number; name?: string; dueDate?: string }>({});
  const [dbModalOpen, setDbModalOpen] = useState(false);
  const [changePasswordModalOpen, setChangePasswordModalOpen] = useState(false);
  const [trustedDevicesModalOpen, setTrustedDevicesModalOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [createFollowUpModalOpen, setCreateFollowUpModalOpen] = useState(false);

  // Return Status Warning Modal State & Toast Banner State
  const [returnWarningState, setReturnWarningState] = useState<{
    isOpen: boolean;
    mode?: 'mark_returned' | 'revert_status';
    taskId?: number;
    appId?: number;
    clientName?: string;
    applicationCode?: string;
    taskTitle?: string;
    dueDate?: string;
    previousStatus?: ApplicationStatus;
  } | null>(null);
  const [returnWarningLoading, setReturnWarningLoading] = useState(false);
  const [returnStatusBanner, setReturnStatusBanner] = useState<{
    clientName: string;
    appCode: string;
    mode?: 'returned' | 'revert';
    targetStatus?: ApplicationStatus;
  } | null>(null);

  // Auto-hide return status toast banner after 7 seconds
  useEffect(() => {
    if (!returnStatusBanner) return;
    const timer = setTimeout(() => {
      setReturnStatusBanner(null);
    }, 7000);
    return () => clearTimeout(timer);
  }, [returnStatusBanner]);

  // Authentication State & Instant Stale-While-Revalidate Hydration
  const initialUserRef = useRef<User | null>(api.getCurrentUser());
  const initialSnapshotRef = useRef<BootstrapPayload | null>(
    initialUserRef.current ? api.getCachedBootstrap(initialUserRef.current.id) : null
  );
  const [currentUser, setCurrentUser] = useState<User | null>(initialUserRef.current);
  const [authChecking, setAuthChecking] = useState(!Boolean(initialUserRef.current));

  // Data State (seeded synchronously from per-user snapshot for 0ms first paint)
  const [users, setUsers] = useState<User[]>(() => initialSnapshotRef.current?.users || []);
  const [clients, setClients] = useState<Client[]>(() => initialSnapshotRef.current?.clients || []);
  const [applications, setApplications] = useState<VisaApplication[]>(() => initialSnapshotRef.current?.applications || []);
  const [tasks, setTasks] = useState<Task[]>(() => initialSnapshotRef.current?.tasks || []);
  const [visaTypes, setVisaTypes] = useState<VisaType[]>(() =>
    (initialSnapshotRef.current?.visaTypes || []).filter((v) => v.is_active !== 0)
  );
  const [requirementTags, setRequirementTags] = useState<VisaRequirementTag[]>(
    () => initialSnapshotRef.current?.requirementTags || []
  );
  const [hotels, setHotels] = useState<Hotel[]>(() => initialSnapshotRef.current?.hotels || []);
  const [hotelBookings, setHotelBookings] = useState<HotelBooking[]>(() => initialSnapshotRef.current?.hotelBookings || []);
  const [followUps, setFollowUps] = useState<FollowUp[]>(() => initialSnapshotRef.current?.followUps || []);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(() => initialSnapshotRef.current?.metrics || null);
  const [dbStatus, setDbStatus] = useState<DatabaseStatus | null>(() => initialSnapshotRef.current?.dbStatus || null);
  const [loading, setLoading] = useState(false);
  const [profileRefreshKey, setProfileRefreshKey] = useState(0);
  const inFlightRefreshRef = useRef<Promise<void> | null>(null);
  const pendingRefreshQueuedRef = useRef<boolean>(false);
  const secretCheckInFlightRef = useRef<Promise<void> | null>(null);
  const lastDataVersionRef = useRef<number>(
    typeof initialSnapshotRef.current?.dataVersion === 'number' ? initialSnapshotRef.current.dataVersion : -1
  );

  const applyBootstrapData = (data: BootstrapPayload) => {
    if (data.metrics) setMetrics(data.metrics);
    if (Array.isArray(data.clients)) setClients(data.clients);
    if (Array.isArray(data.applications)) setApplications(data.applications);
    if (Array.isArray(data.tasks)) setTasks(data.tasks);
    if (Array.isArray(data.visaTypes)) setVisaTypes(data.visaTypes.filter((v) => v.is_active !== 0));
    if (Array.isArray(data.requirementTags)) setRequirementTags(data.requirementTags);
    if (Array.isArray(data.hotels)) setHotels(data.hotels);
    if (Array.isArray(data.hotelBookings)) setHotelBookings(data.hotelBookings);
    if (Array.isArray(data.followUps)) setFollowUps(data.followUps);
    if (data.dbStatus) setDbStatus(data.dbStatus);
    if (Array.isArray(data.users)) setUsers(data.users);

    if (typeof data.dataVersion === 'number') {
      if (data.dataVersion !== lastDataVersionRef.current) {
        lastDataVersionRef.current = data.dataVersion;
        setProfileRefreshKey((prev) => prev + 1);
      }
    } else {
      setProfileRefreshKey((prev) => prev + 1);
    }
  };

  // Load all primary data in a single unified bootstrap call (with queued re-run so updates are never dropped)
  const refreshAllData = async (silent: boolean = false) => {
    if (!api.getCurrentUser()) {
      return;
    }

    if (inFlightRefreshRef.current) {
      pendingRefreshQueuedRef.current = true;
      return inFlightRefreshRef.current;
    }

    const promise = (async () => {
      try {
        if (!silent) {
          setLoading(true);
        }

        try {
          const data = await api.getBootstrapData();
          applyBootstrapData(data);
        } catch {
          // Fallback if bootstrap fails
          const [mtrRes, clsRes, appsRes, tsksRes, vtsRes, reqTagsRes, htlsRes, hbkgsRes, fusRes, dbsRes, usrsRes] =
            await Promise.allSettled([
              api.getDashboardMetrics(),
              api.getClients(),
              api.getApplications(),
              api.getTasks(),
              api.getVisaTypes(true),
              api.getRequirementTags(false),
              api.getHotels(false),
              api.getHotelBookings(),
              api.getFollowUps(),
              api.getDbStatus(),
              api.getUsers(),
            ]);
          if (mtrRes.status === 'fulfilled') setMetrics(mtrRes.value);
          if (clsRes.status === 'fulfilled') setClients(clsRes.value);
          if (appsRes.status === 'fulfilled') setApplications(appsRes.value);
          if (tsksRes.status === 'fulfilled') setTasks(tsksRes.value);
          if (vtsRes.status === 'fulfilled') setVisaTypes(vtsRes.value);
          if (reqTagsRes.status === 'fulfilled') setRequirementTags(reqTagsRes.value);
          if (htlsRes.status === 'fulfilled') setHotels(htlsRes.value);
          if (hbkgsRes.status === 'fulfilled') setHotelBookings(hbkgsRes.value);
          if (fusRes.status === 'fulfilled') setFollowUps(fusRes.value);
          if (dbsRes.status === 'fulfilled') setDbStatus(dbsRes.value);
          if (usrsRes.status === 'fulfilled') setUsers(usrsRes.value);
          setProfileRefreshKey((prev) => prev + 1);
        }
      } catch (err: any) {
        console.warn('[SN Travels] Non-fatal issue during refreshAllData:', err);
      } finally {
        if (!silent) {
          setLoading(false);
        }
        inFlightRefreshRef.current = null;
        if (pendingRefreshQueuedRef.current) {
          pendingRefreshQueuedRef.current = false;
          void refreshAllData(true);
        }
      }
    })();

    inFlightRefreshRef.current = promise;
    return promise;
  };

  // Helper to extract candidate secret key strictly from the browser URL
  const extractCandidateKey = (): string => {
    try {
      // 1. Query parameters in URL: ?key=... or ?access_key=... or ?token=... or ?secret=...
      const urlParams = new URLSearchParams(window.location.search);
      const queryKey =
        urlParams.get('key') ||
        urlParams.get('access_key') ||
        urlParams.get('token') ||
        urlParams.get('secret');
      if (queryKey && queryKey.trim()) {
        return queryKey.trim();
      }

      // 2. Secret URL path formats: /access/:slug or /secret-login/:slug or /login/:slug
      const pathname = window.location.pathname.replace(/^\/+|\/+$/g, '');
      const segments = pathname.split('/');
      if (segments.length >= 2) {
        const prefix = segments[0].toLowerCase();
        if (prefix === 'access' || prefix === 'secret-login' || prefix === 'login') {
          const candidate = segments.slice(1).join('/');
          if (candidate && candidate.trim()) {
            return candidate.trim();
          }
        }
      }
    } catch (e) {
      // ignore
    }
    return '';
  };

  const checkSecretGate = async () => {
    if (secretCheckInFlightRef.current) {
      return secretCheckInFlightRef.current;
    }
    const run = (async () => {
      try {
        setSecretGateChecking(true);
        const candidateKey = extractCandidateKey();
        const res = await api.checkSecretLogin(candidateKey || undefined);

        if (!res.protected) {
          // Protection is disabled -> anyone can access login screen
          setSecretGatePassed(true);
          setVerifiedSecretKey(null);
        } else if (res.valid) {
          // Valid secret URL key strictly in URL -> permit access to login
          setSecretGatePassed(true);
          const resolvedKey = res.key || candidateKey;
          setVerifiedSecretKey(resolvedKey);
        } else {
          // Invalid or missing secret key in URL -> gate closed, show 404!
          setSecretGatePassed(false);
          setVerifiedSecretKey(null);
        }
      } catch (err) {
        console.warn('[Gatekeeper] Secret gate verification error:', err);
        setSecretGatePassed(false);
      } finally {
        setSecretGateChecking(false);
        secretCheckInFlightRef.current = null;
      }
    })();
    secretCheckInFlightRef.current = run;
    return run;
  };

  // Verify session on mount and setup auth error interceptor
  useEffect(() => {
    const unsub = api.onAuthError(() => {
      setCurrentUser(null);
      setLoading(false);
      checkSecretGate();
    });

    const verifySession = async () => {
      const savedUser = api.getCurrentUser();
      if (!savedUser) {
        // Run session-cookie fallback check AND secret login gate check in PARALLEL to eliminate sequential latency
        const candidateKey = extractCandidateKey();
        const [meResult, gateResult] = await Promise.allSettled([
          api.getMe({ suppressAuthError: true }),
          api.checkSecretLogin(candidateKey || undefined),
        ]);

        if (meResult.status === 'fulfilled') {
          const verified = meResult.value;
          setCurrentUser(verified);
          const cached = api.getCachedBootstrap(verified.id);
          if (cached) applyBootstrapData(cached);
          setSecretGateChecking(false);
          setAuthChecking(false);
          void refreshAllData(Boolean(cached));
          return;
        }

        if (gateResult.status === 'fulfilled') {
          const res = gateResult.value;
          if (!res.protected) {
            setSecretGatePassed(true);
            setVerifiedSecretKey(null);
          } else if (res.valid) {
            setSecretGatePassed(true);
            setVerifiedSecretKey(res.key || candidateKey);
          } else {
            setSecretGatePassed(false);
            setVerifiedSecretKey(null);
          }
        } else {
          setSecretGatePassed(false);
        }
        setSecretGateChecking(false);
        setAuthChecking(false);
        return;
      }

      setSecretGateChecking(false);
      // Fire initial data hydration immediately in parallel with session verification (silent if cached snapshot already rendered)
      void refreshAllData(Boolean(initialSnapshotRef.current));

      try {
        const verified = await api.getMe();
        setCurrentUser(verified);
      } catch (e: any) {
        // Only sign out if the server explicitly rejected the token (401 Unauthorized)
        if (e?.status === 401) {
          api.setCurrentUser(null);
          setCurrentUser(null);
          await checkSecretGate();
        } else {
          console.warn('[SN Travels] Transient error verifying session on refresh; keeping local session:', e);
        }
      } finally {
        setAuthChecking(false);
      }
    };

    verifySession();
    return () => unsub();
  }, []);

  // Real-Time Server-Sent Events (SSE) Stream & Smart Visibility-Aware Polling
  const currentUserId = currentUser?.id ?? null;
  useEffect(() => {
    if (!currentUserId) return;

    let cancelled = false;
    let eventSource: EventSource | null = null;
    let sseConnected = false;
    let lastPollAt = Date.now();

    const connectSse = async () => {
      try {
        let sseUrl = '/api/events';
        try {
          const { ticket } = await api.getSseTicket();
          if (ticket) {
            sseUrl = `/api/events?ticket=${encodeURIComponent(ticket)}`;
          }
        } catch {
          // Fallback to HttpOnly cookie authentication if ticket request fails
        }
        if (cancelled) return;

        eventSource = new EventSource(sseUrl);
        eventSource.onopen = () => {
          sseConnected = true;
        };
        eventSource.onerror = () => {
          sseConnected = false;
        };
        eventSource.onmessage = (event) => {
          try {
            const parsed = JSON.parse(event.data);
            if (parsed && parsed.type === 'connected') {
              sseConnected = true;
            } else if (parsed && parsed.type === 'data_changed') {
              lastPollAt = Date.now();
              refreshAllData(true);
            }
          } catch {}
        };
      } catch (e) {
        console.warn('[SSE] EventSource connection failed, falling back to polling:', e);
      }
    };

    void connectSse();

    // Smart background fallback poll: every 45s when SSE is live, or every 15s if SSE is disconnected
    const interval = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const elapsed = Date.now() - lastPollAt;
      const requiredInterval = sseConnected ? 45000 : 15000;
      if (elapsed >= requiredInterval) {
        lastPollAt = Date.now();
        refreshAllData(true);
      }
    }, 15000);

    return () => {
      cancelled = true;
      if (eventSource) {
        eventSource.close();
      }
      clearInterval(interval);
    };
  }, [currentUserId]);

  // Helper to parse browser pathname to active NavTab & Client ID
  const parsePathToTab = (pathname: string): { tab: NavTab; clientId?: number } => {
    const clean = pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!clean || clean === 'dashboard') return { tab: 'dashboard' };
    if (clean === 'clients') return { tab: 'clients' };
    if (clean.startsWith('clients/')) {
      const idStr = clean.replace('clients/', '');
      const id = parseInt(idStr, 10);
      if (!isNaN(id)) return { tab: 'clients', clientId: id };
    }
    if (clean === 'applications') return { tab: 'applications' };
    if (clean === 'hotels') return { tab: 'hotels' };
    if (clean === 'followups') return { tab: 'followups' };
    if (clean === 'invoices') return { tab: 'invoices' };
    if (clean === 'calendar') return { tab: 'calendar' };
    if (clean === 'tasks') return { tab: 'tasks' };
    if (clean === 'public-website') return { tab: 'public-website' };
    if (clean === 'settings') return { tab: 'settings' };
    if (clean === 'settings/security') {
      setSettingsTab('security');
      return { tab: 'settings' };
    }
    // Secret access URLs when authenticated stay on workspace
    if (clean.startsWith('access/') || clean.startsWith('secret-login/')) {
      return { tab: 'dashboard' };
    }
    return { tab: '404' };
  };

  // Synchronize browser history and tabs
  const navigateTo = (tab: NavTab, clientId?: number | null) => {
    setCurrentTab(tab);
    if (tab === 'clients' && clientId) {
      setSelectedClientId(clientId);
      window.history.pushState(null, '', `/clients/${clientId}`);
    } else if (tab === 'dashboard') {
      setSelectedClientId(null);
      window.history.pushState(null, '', '/');
    } else if (tab === '404') {
      setSelectedClientId(null);
    } else {
      setSelectedClientId(null);
      window.history.pushState(null, '', `/${tab}`);
    }
  };

  // Sync on initial load and handle browser Back/Forward (popstate)
  useEffect(() => {
    const handlePopState = () => {
      const parsed = parsePathToTab(window.location.pathname);
      setCurrentTab(parsed.tab);
      if (parsed.clientId) {
        setSelectedClientId(parsed.clientId);
      } else {
        setSelectedClientId(null);
      }
      // ONLY check secret gate if user is NOT authenticated
      if (!api.getCurrentUser()) {
        checkSecretGate();
      }
    };

    handlePopState();
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleLoginSuccess = (user: User, bootstrap?: BootstrapPayload) => {
    setCurrentUser(user);
    // Replace URL cleanly with root dashboard
    window.history.replaceState(null, '', '/');
    setCurrentTab('dashboard');
    if (bootstrap) {
      applyBootstrapData(bootstrap);
    } else {
      refreshAllData(false);
    }
  };

  const handleLogout = async () => {
    await api.logout();
    lastDataVersionRef.current = -1;
    setCurrentUser(null);
    setMetrics(null);
    setClients([]);
    setApplications([]);
    setTasks([]);
    setUsers([]);
    setHotels([]);
    setHotelBookings([]);
    setFollowUps([]);
    setSecretGatePassed(false);
    setVerifiedSecretKey(null);
    window.history.pushState(null, '', '/');
    checkSecretGate();
  };

  // Open Client Profile
  const handleOpenClient = (clientId: number) => {
    navigateTo('clients', clientId);
  };

  // Back to Clients list
  const handleBackToClients = () => {
    navigateTo('clients');
  };

  // New application trigger
  const handleOpenNewAppForClient = (clientId?: number, clientName?: string) => {
    setNewAppClientInfo({ id: clientId, name: clientName });
    setNewAppModalOpen(true);
  };

  // New task trigger
  const handleOpenNewTaskForClient = (clientId?: number, clientName?: string, dueDate?: string) => {
    setNewTaskClientInfo({ id: clientId, name: clientName, dueDate });
    setNewTaskModalOpen(true);
  };

  // Status update modal trigger
  const handleOpenStatusModal = (applicationId: number) => {
    const app = applications.find((a) => a.id === applicationId);
    if (app) {
      setStatusTargetApp(app);
      setStatusModalOpen(true);
    }
  };

  // Toggle task with instant optimistic local update & Return Status Warning Modal for collection/delivery tasks
  const handleToggleTask = async (taskId: number, fallbackTask?: Task) => {
    const task = tasks.find((t) => t.id === taskId) || fallbackTask;
    if (!task) return;

    // Upcoming Client tasks cannot be marked as completed (they can only be removed by changing status or deleting the application)
    if (/^Upcoming Client\s*-/i.test(task.title || '')) {
      return;
    }

    const isFollowUpTask =
      (task.title || '').startsWith('[Follow-up]') ||
      followUps.some((f) => Number(f.task_id) === Number(task.id));

    // Only genuine collection/delivery tasks interact with application Returned status
    const isCollectionOrDeliveryTask =
      !isFollowUpTask &&
      (Number(task.is_delivery_task) === 1 ||
        /delivery|collection/i.test(task.title || ''));

    // If it's a follow-up task or standard non-delivery task, toggle directly without touching application status!
    if (!isCollectionOrDeliveryTask) {
      await executeToggleTask(taskId);
      return;
    }

    // If delivery/collection task is currently Pending and being marked as Completed -> ALWAYS warn about going to Returned status
    if (task.status !== 'Completed') {
      const linkedApp =
        (task.application_id ? applications.find((a) => a.id === task.application_id) : undefined) ||
        applications.find(
          (a) =>
            a.client_id === task.client_id &&
            (a.status === 'Pending Collection' || Boolean(a.delivery_date) || a.status !== 'Returned')
        ) ||
        applications.find((a) => a.client_id === task.client_id);

      setReturnWarningState({
        isOpen: true,
        mode: 'mark_returned',
        taskId: task.id,
        appId: linkedApp?.id || task.application_id || undefined,
        clientName: linkedApp?.client_name || task.client_name || 'Client',
        applicationCode:
          linkedApp?.application_id ||
          task.application_code ||
          (linkedApp ? `APP-#${linkedApp.id}` : task.application_id ? `APP-#${task.application_id}` : 'Visa Application'),
        taskTitle: task.title,
        dueDate: task.due_date,
      });
      return;
    } else {
      // If delivery/collection task is currently Completed and being marked as Uncompleted (Pending)
      const linkedApp =
        (task.application_id ? applications.find((a) => a.id === task.application_id) : undefined) ||
        applications.find((a) => a.client_id === task.client_id && a.status === 'Returned') ||
        applications.find((a) => a.client_id === task.client_id);

      if (linkedApp && linkedApp.status === 'Returned') {
        let prevStatus: ApplicationStatus = 'Pending Collection';
        try {
          const appDetail = await api.getApplicationById(linkedApp.id);
          if (appDetail && appDetail.history) {
            const returnedRecord = appDetail.history.find((h) => h.new_status === 'Returned');
            if (returnedRecord && returnedRecord.old_status && returnedRecord.old_status !== 'Returned') {
              prevStatus = returnedRecord.old_status as ApplicationStatus;
            }
          }
        } catch {
          // fallback
        }

        setReturnWarningState({
          isOpen: true,
          mode: 'revert_status',
          taskId: task.id,
          appId: linkedApp.id,
          clientName: linkedApp.client_name || task.client_name || 'Client',
          applicationCode: linkedApp.application_id || task.application_code || `APP-#${linkedApp.id}`,
          taskTitle: task.title,
          dueDate: task.due_date,
          previousStatus: prevStatus,
        });
        return;
      }
    }

    // Direct toggle for standard tasks
    await executeToggleTask(taskId);
  };

  const executeToggleTask = async (taskId: number, appIdToReturn?: number) => {
    const targetTask = tasks.find((t) => t.id === taskId);
    const newStatus = targetTask?.status === 'Completed' ? 'Pending' : 'Completed';

    setTasks((prev) =>
      prev.map((t) =>
        t.id === taskId
          ? { ...t, status: newStatus, completed_at: newStatus === 'Completed' ? new Date().toISOString() : null }
          : t
      )
    );
    try {
      if (appIdToReturn) {
        await api.updateApplicationStatus(appIdToReturn, 'Returned', undefined, 'Collection date task completed');
      }
      await api.updateTask(taskId, { status: newStatus });
      setProfileRefreshKey((prev) => prev + 1);
      refreshAllData(true);
    } catch (err) {
      console.error(err);
      setProfileRefreshKey((prev) => prev + 1);
      refreshAllData(true);
    }
  };

  const handleConfirmReturnWarning = async () => {
    if (!returnWarningState) return;
    setReturnWarningLoading(true);
    const { mode, appId, taskId, clientName, applicationCode, previousStatus } = returnWarningState;
    const isRevert = mode === 'revert_status';

    if (isRevert) {
      const targetStatus: ApplicationStatus = previousStatus || 'Pending Collection';

      // Optimistically update local application and task states
      if (appId) {
        setApplications((prev) =>
          prev.map((a) => (a.id === appId ? { ...a, status: targetStatus } : a))
        );
        const targetApp = applications.find((a) => a.id === appId);
        setTasks((prev) =>
          prev.map((t) => {
            if (
              !t.title.startsWith('[Follow-up]') &&
              (t.application_id === appId ||
                (targetApp &&
                  t.client_id === targetApp.client_id &&
                  (t.is_delivery_task === 1 || /delivery|collection/i.test(t.title))))
            ) {
              return { ...t, status: 'Pending', completed_at: null };
            }
            return t;
          })
        );
      }
      if (taskId) {
        setTasks((prev) =>
          prev.map((t) =>
            t.id === taskId
              ? { ...t, status: 'Pending', completed_at: null }
              : t
          )
        );
      }

      try {
        if (appId) {
          await api.updateApplicationStatus(
            appId,
            targetStatus,
            undefined,
            `Reverted application status from Returned to ${targetStatus} because collection task was marked uncompleted.`
          );
        }
        if (taskId) {
          await api.updateTask(taskId, { status: 'Pending' });
        }
        setReturnStatusBanner({
          clientName: clientName || 'Client',
          appCode: applicationCode || 'Application',
          mode: 'revert',
          targetStatus: targetStatus,
        });
        setReturnWarningState(null);
        setProfileRefreshKey((prev) => prev + 1);
        refreshAllData(true);
      } catch (err) {
        console.error('Failed to revert collection task & application status:', err);
        setProfileRefreshKey((prev) => prev + 1);
        refreshAllData(true);
      } finally {
        setReturnWarningLoading(false);
      }
    } else {
      // Mark as Returned
      if (appId) {
        setApplications((prev) =>
          prev.map((a) => (a.id === appId ? { ...a, status: 'Returned' } : a))
        );
        const targetApp = applications.find((a) => a.id === appId);
        setTasks((prev) =>
          prev.map((t) => {
            if (
              !t.title.startsWith('[Follow-up]') &&
              (t.application_id === appId ||
                (targetApp &&
                  t.client_id === targetApp.client_id &&
                  (t.is_delivery_task === 1 || /delivery|collection/i.test(t.title))))
            ) {
              return { ...t, status: 'Completed', completed_at: new Date().toISOString() };
            }
            return t;
          })
        );
      }
      if (taskId) {
        setTasks((prev) =>
          prev.map((t) =>
            t.id === taskId
              ? { ...t, status: 'Completed', completed_at: new Date().toISOString() }
              : t
          )
        );
      }

      try {
        if (appId) {
          await api.updateApplicationStatus(
            appId,
            'Returned',
            undefined,
            'Collection date task completed on calendar'
          );
        }
        if (taskId) {
          await api.updateTask(taskId, { status: 'Completed' });
        }
        setReturnStatusBanner({
          clientName: clientName || 'Client',
          appCode: applicationCode || 'Application',
          mode: 'returned',
        });
        setReturnWarningState(null);
        setProfileRefreshKey((prev) => prev + 1);
        refreshAllData(true);
      } catch (err) {
        console.error('Failed to complete collection task & return application:', err);
        setProfileRefreshKey((prev) => prev + 1);
        refreshAllData(true);
      } finally {
        setReturnWarningLoading(false);
      }
    }
  };

  // Direct toggle for application collection date event on calendar
  const handleToggleApplicationDelivery = async (app: VisaApplication) => {
    if (app.status === 'Upcoming') {
      return;
    }
    if (app.status === 'Returned') {
      let prevStatus: ApplicationStatus = 'Pending Collection';
      try {
        const appDetail = await api.getApplicationById(app.id);
        if (appDetail && appDetail.history) {
          const returnedRecord = appDetail.history.find((h) => h.new_status === 'Returned');
          if (returnedRecord && returnedRecord.old_status && returnedRecord.old_status !== 'Returned') {
            prevStatus = returnedRecord.old_status as ApplicationStatus;
          }
        }
      } catch {
        // fallback
      }

      setReturnWarningState({
        isOpen: true,
        mode: 'revert_status',
        appId: app.id,
        clientName: app.client_name || 'Client',
        applicationCode: app.application_id || `APP-#${app.id}`,
        taskTitle: `Collection Date: ${app.client_name || 'Client'} (${app.visa_type_name || 'Visa'})`,
        dueDate: app.delivery_date || undefined,
        previousStatus: prevStatus,
      });
    } else {
      setReturnWarningState({
        isOpen: true,
        mode: 'mark_returned',
        appId: app.id,
        clientName: app.client_name || 'Client',
        applicationCode: app.application_id || `APP-#${app.id}`,
        taskTitle: `Collection Date: ${app.client_name || 'Client'} (${app.visa_type_name || 'Visa'})`,
        dueDate: app.delivery_date || undefined,
      });
    }
  };

  // Delete task with instant optimistic local update and silent background refresh
  const handleDeleteTask = async (taskId: number) => {
    const taskToDelete = tasks.find((t) => t.id === taskId);
    setTasks((prev) => prev.filter((t) => t.id !== taskId));

    if (taskToDelete && taskToDelete.application_id) {
      const titleLower = (taskToDelete.title || '').toLowerCase();
      const isFollowUp = titleLower.startsWith('[follow-up]');
      const isDeliveryTask =
        !isFollowUp &&
        (taskToDelete.is_delivery_task === 1 ||
          titleLower.startsWith('delivery -') ||
          titleLower.includes('delivery') ||
          titleLower.includes('collection') ||
          titleLower.includes('upcoming'));
      if (isDeliveryTask) {
        setApplications((prev) =>
          prev.map((a) =>
            a.id === taskToDelete.application_id ? { ...a, delivery_date: null } : a
          )
        );
      }
    }

    try {
      await api.deleteTask(taskId);
      refreshAllData(true);
    } catch (err) {
      console.error(err);
      refreshAllData(true);
    }
  };

  // Handle client creation success
  const handleClientCreated = (newClient: Client) => {
    setClients((prev) => [newClient, ...prev.filter((c) => c.id !== newClient.id)]);
    setMetrics((prev) =>
      prev
        ? {
            ...prev,
            total_clients: prev.total_clients + 1,
            recent_clients: [
              { ...newClient, active_status: 'New' },
              ...prev.recent_clients.filter((c) => c.id !== newClient.id),
            ].slice(0, 6),
          }
        : prev
    );
    refreshAllData(true);
    // Open the new client's profile immediately with proper URL synchronization
    navigateTo('clients', newClient.id);
  };

  if (authChecking || (!currentUser && secretGateChecking)) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center text-white font-sans">
        <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-sky-600 to-sky-400 flex items-center justify-center font-black font-serif text-2xl mb-4 shadow-xl shadow-sky-600/30 animate-pulse">
          SN
        </div>
        <div className="text-sm text-slate-300 font-semibold tracking-wide">SN Travels Agency</div>
        <p className="text-xs text-slate-500 mt-1">Verifying encrypted security session...</p>
      </div>
    );
  }

  if (!currentUser) {
    if (!secretGatePassed) {
      return (
        <React.Suspense fallback={<div className="min-h-screen bg-slate-950" />}>
          <NotFoundPage
            requestedPath={window.location.pathname}
            isAuthenticated={false}
            onAccessKeyEntered={(key) => {
              setSecretGatePassed(true);
              setVerifiedSecretKey(key);
            }}
            onNavigate={(tab) => {
              window.location.href = `/${tab}`;
            }}
          />
        </React.Suspense>
      );
    }

    return (
      <LoginView
        onLoginSuccess={handleLoginSuccess}
        secretKey={verifiedSecretKey || undefined}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans text-slate-800 antialiased selection:bg-sky-500 selection:text-white">
      <div className="flex flex-1 min-h-screen">
        {/* Sidebar */}
        <Sidebar
          currentTab={currentTab}
          onSelectTab={(tab) => navigateTo(tab)}
          userRole={currentUser?.role}
          mobileOpen={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
          onOpenMobile={() => setMobileSidebarOpen(true)}
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebarCollapsed}
          todayTasksCount={metrics?.today_tasks || 0}
          attentionAppsCount={
            applications.filter(
              (a) =>
                a.status === 'File Missing' ||
                a.status === 'Need to Prepare' ||
                a.status === 'Modify' ||
                a.status === 'Rejected' ||
                a.status === 'Pending Collection' ||
                (a.status === 'Online Review Completed' && (!a.delivery_date || !String(a.delivery_date).trim()))
            ).length ||
            metrics?.apps_requiring_attention?.length ||
            0
          }
          activeHotelsCount={hotelBookings.filter(b => b.status === 'Confirmed' || b.status === 'Checked In').length}
          dueFollowUpsCount={followUps.filter(f => f.status === 'Pending' && (f.due_date <= getLocalDateString())).length}
        />

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col min-w-0 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]">
          <Header
            currentUser={currentUser}
            onLogout={handleLogout}
            onOpenChangePassword={() => setChangePasswordModalOpen(true)}
            onOpenTrustedDevices={() => setTrustedDevicesModalOpen(true)}
            users={users}
            onOpenNewClient={() => setCreateClientModalOpen(true)}
            onOpenPassportScanner={() => setPassportScannerModalOpen(true)}
            onOpenDbModal={() => setDbModalOpen(true)}
            dbStatus={dbStatus}
            searchQuery={globalSearch}
            onGlobalSearch={(q) => {
              setGlobalSearch(q);
              if (q && currentTab !== 'clients') {
                navigateTo('clients');
              }
            }}
            onToggleMobileSidebar={() => setMobileSidebarOpen(!mobileSidebarOpen)}
            onOpenCommandPalette={() => setCommandPaletteOpen(true)}
            missingDeliveryApps={applications.filter(
              (a) => a.status === 'Online Review Completed' && (!a.delivery_date || !String(a.delivery_date).trim())
            )}
            onOpenStatusModal={handleOpenStatusModal}
            onNavigateApplications={() => navigateTo('applications')}
          />

          <main
            data-sidebar-collapsed={sidebarCollapsed ? 'true' : 'false'}
            className="flex-1 pb-24 lg:pb-16 workspace-main"
          >
            <React.Suspense fallback={<ViewLoadingSkeleton />}>
              {/* Dashboard View */}
            {currentTab === 'dashboard' && (
              <DashboardView
                metrics={metrics}
                clients={clients}
                applications={applications}
                loading={loading}
                onOpenClient={handleOpenClient}
                onOpenNewClient={() => setCreateClientModalOpen(true)}
                onOpenPassportScanner={() => setPassportScannerModalOpen(true)}
                onOpenNewApplication={() => handleOpenNewAppForClient()}
                onOpenNewFollowUp={() => setCreateFollowUpModalOpen(true)}
                onOpenNewTask={() => handleOpenNewTaskForClient()}
                onToggleTask={handleToggleTask}
                onOpenStatusModal={handleOpenStatusModal}
                onNavigate={(tab) => navigateTo(tab)}
              />
            )}

            {/* Clients Directory / Client Profile */}
            {currentTab === 'clients' && (
              selectedClientId ? (
                <ClientProfileView
                  clientId={selectedClientId}
                  refreshTrigger={profileRefreshKey}
                  onBack={handleBackToClients}
                  onOpenNewApplication={(cid, cname) => handleOpenNewAppForClient(cid, cname)}
                  onOpenNewTask={(cid, cname) => handleOpenNewTaskForClient(cid, cname)}
                  onOpenStatusModal={handleOpenStatusModal}
                  onToggleTask={handleToggleTask}
                  onClientDeleted={() => {
                    setSelectedClientId(null);
                    refreshAllData(true);
                  }}
                  onRefreshData={() => refreshAllData(true)}
                  users={users}
                />
              ) : (
                <ClientsView
                  clients={clients}
                  loading={loading}
                  onOpenClient={handleOpenClient}
                  onOpenNewClient={() => setCreateClientModalOpen(true)}
                  onOpenPassportScanner={() => setPassportScannerModalOpen(true)}
                  onOpenNewApplication={(cid, cname) => handleOpenNewAppForClient(cid, cname)}
                  searchFilter={globalSearch}
                  onRefreshData={() => refreshAllData(true)}
                />
              )
            )}

            {/* Applications View */}
            {currentTab === 'applications' && (
              <ApplicationsView
                applications={applications}
                loading={loading}
                visaTypes={visaTypes}
                requirementTags={requirementTags}
                onOpenClient={handleOpenClient}
                onOpenNewApplication={() => handleOpenNewAppForClient()}
                onOpenStatusModal={handleOpenStatusModal}
                onOpenSettingsTags={() => {
                  setSettingsTab('tags');
                  navigateTo('settings');
                }}
                searchFilter={globalSearch}
                onRefreshData={() => refreshAllData(true)}
              />
            )}

            {/* Hotels View — Placed between Applications and Calendar as requested */}
            {currentTab === 'hotels' && (
              <HotelsView
                clients={clients}
                hotels={hotels}
                onOpenClient={handleOpenClient}
                onOpenSettingsHotels={() => {
                  setSettingsTab('hotels');
                  navigateTo('settings');
                }}
                searchFilter={globalSearch}
                onRefreshData={() => refreshAllData(true)}
              />
            )}

            {/* Follow-ups View — Placed after Hotels and before Calendar as requested */}
            {currentTab === 'followups' && (
              <FollowUpsView
                followUps={followUps}
                clients={clients}
                users={users}
                onOpenClient={handleOpenClient}
                onNewApplication={(clientInfo) => {
                  setNewAppClientInfo(clientInfo);
                  setNewAppModalOpen(true);
                }}
                onRefreshData={() => refreshAllData(true)}
              />
            )}

            {/* Invoices View — Customer Billing & Invoices */}
            {currentTab === 'invoices' && (
              <InvoicesView
                currentUser={currentUser}
                clients={clients}
                onSelectClient={(cid) => handleOpenClient(cid)}
              />
            )}

            {/* Calendar View */}
            {currentTab === 'calendar' && (
              <CalendarView
                tasks={tasks}
                applications={applications}
                clients={clients}
                users={users}
                hotelBookings={hotelBookings}
                onOpenNewTask={(date?: string) => handleOpenNewTaskForClient(undefined, undefined, date)}
                onToggleTask={handleToggleTask}
                onToggleApplicationDelivery={handleToggleApplicationDelivery}
                onDeleteTask={handleDeleteTask}
                onOpenClient={handleOpenClient}
                onOpenStatusModal={handleOpenStatusModal}
                onRefreshData={(silent?: boolean) => refreshAllData(silent !== false)}
              />
            )}

            {/* Tasks View */}
            {currentTab === 'tasks' && (
              <TasksView
                tasks={tasks}
                loading={loading}
                onOpenNewTask={() => handleOpenNewTaskForClient()}
                onToggleTask={handleToggleTask}
                onDeleteTask={handleDeleteTask}
                onOpenClient={handleOpenClient}
              />
            )}

            {/* Public Website Management View (Admin & Super Admin) */}
            {currentTab === 'public-website' && (
              <PublicWebsiteManagementView currentUser={currentUser} />
            )}

            {/* Settings View */}
            {currentTab === 'settings' && (
              <SettingsView
                currentUser={currentUser}
                dbStatus={dbStatus}
                initialTab={settingsTab}
                onTabChange={(tab) => setSettingsTab(tab)}
                onOpenDbModal={() => setDbModalOpen(true)}
                onHotelsUpdated={() => refreshAllData(true)}
                onDataPurged={() => refreshAllData(true)}
              />
            )}

            {/* 404 Not Found View */}
            {currentTab === '404' && (
              <NotFoundPage
                isAuthenticated={true}
                onNavigate={(tab) => navigateTo(tab)}
                onSearch={(q) => {
                  setGlobalSearch(q);
                  navigateTo('clients');
                }}
                requestedPath={window.location.pathname}
              />
            )}
            </React.Suspense>
          </main>
        </div>
      </div>

      {/* Modals (lazy-loaded on demand to keep initial JS bundle fast) */}
      {createClientModalOpen && (
        <React.Suspense fallback={null}>
          <CreateClientModal
            isOpen={createClientModalOpen}
            onClose={() => {
              setCreateClientModalOpen(false);
              setScannedPassportData(null);
            }}
            onClientCreated={handleClientCreated}
            onOpenExistingClient={(cid) => {
              navigateTo('clients', cid);
            }}
            initialPassportData={scannedPassportData}
            onOpenPassportScanner={() => setPassportScannerModalOpen(true)}
          />
        </React.Suspense>
      )}

      {passportScannerModalOpen && (
        <React.Suspense fallback={null}>
          <PassportScannerModal
            isOpen={passportScannerModalOpen}
            onClose={() => setPassportScannerModalOpen(false)}
            onUseDataForNewClient={(data) => {
              setScannedPassportData(data);
              setPassportScannerModalOpen(false);
              setCreateClientModalOpen(true);
            }}
            onOpenExistingClient={(clientId) => {
              setPassportScannerModalOpen(false);
              navigateTo('clients', clientId);
            }}
          />
        </React.Suspense>
      )}

      {newAppModalOpen && (
        <React.Suspense fallback={null}>
          <NewApplicationModal
            isOpen={newAppModalOpen}
            onClose={() => setNewAppModalOpen(false)}
            clientId={newAppClientInfo.id}
            clientName={newAppClientInfo.name}
            clients={clients}
            onApplicationCreated={() => refreshAllData(true)}
          />
        </React.Suspense>
      )}

      {statusModalOpen && (
        <React.Suspense fallback={null}>
          <ApplicationStatusModal
            isOpen={statusModalOpen}
            onClose={() => setStatusModalOpen(false)}
            application={statusTargetApp}
            visaTypes={visaTypes}
            onStatusUpdated={(updatedApp) => {
              if (updatedApp) {
                setApplications((prev) =>
                  prev.map((a) => (a.id === updatedApp.id ? { ...a, ...updatedApp } : a))
                );
                setStatusTargetApp((prev) =>
                  prev && prev.id === updatedApp.id ? { ...prev, ...updatedApp } : prev
                );
              }
              refreshAllData(true);
            }}
          />
        </React.Suspense>
      )}

      {newTaskModalOpen && (
        <React.Suspense fallback={null}>
          <NewTaskModal
            isOpen={newTaskModalOpen}
            onClose={() => setNewTaskModalOpen(false)}
            clientId={newTaskClientInfo.id}
            initialDueDate={newTaskClientInfo.dueDate}
            clients={clients}
            applications={applications}
            onTaskCreated={() => refreshAllData(true)}
          />
        </React.Suspense>
      )}

      {dbModalOpen && (
        <React.Suspense fallback={null}>
          <DatabaseModal
            isOpen={dbModalOpen}
            onClose={() => setDbModalOpen(false)}
            status={dbStatus}
          />
        </React.Suspense>
      )}

      {changePasswordModalOpen && (
        <React.Suspense fallback={null}>
          <ChangePasswordModal
            isOpen={changePasswordModalOpen}
            onClose={() => setChangePasswordModalOpen(false)}
            onSuccess={() => {
              // Password updated
            }}
          />
        </React.Suspense>
      )}

      {trustedDevicesModalOpen && (
        <React.Suspense fallback={null}>
          <TrustedDevicesModal
            isOpen={trustedDevicesModalOpen}
            onClose={() => setTrustedDevicesModalOpen(false)}
            onCurrentDeviceRemoved={() => {
              setTrustedDevicesModalOpen(false);
              void handleLogout();
            }}
          />
        </React.Suspense>
      )}

      {/* Global Command Palette (⌘K) */}
      {commandPaletteOpen && (
        <React.Suspense fallback={null}>
          <CommandPalette
            isOpen={commandPaletteOpen}
            onClose={() => setCommandPaletteOpen(false)}
            clients={clients}
            applications={applications}
            onNavigate={(tab, clientId) => navigateTo(tab, clientId)}
            onOpenNewClient={() => setCreateClientModalOpen(true)}
            onOpenNewApplication={() => handleOpenNewAppForClient()}
            onOpenNewFollowUp={() => setCreateFollowUpModalOpen(true)}
            onOpenNewTask={() => handleOpenNewTaskForClient()}
            onOpenPassportScanner={() => setPassportScannerModalOpen(true)}
          />
        </React.Suspense>
      )}

      {/* Quick Follow-up creation modal */}
      {createFollowUpModalOpen && (
        <React.Suspense fallback={null}>
          <CreateFollowUpModal
            isOpen={createFollowUpModalOpen}
            onClose={() => setCreateFollowUpModalOpen(false)}
            clients={clients}
            users={users}
            onSuccess={() => refreshAllData(true)}
          />
        </React.Suspense>
      )}

      {/* Return Status Warning Modal */}
      {returnWarningState?.isOpen && (
        <React.Suspense fallback={null}>
          <ReturnStatusWarningModal
            isOpen={!!returnWarningState?.isOpen}
            onClose={() => setReturnWarningState(null)}
            onConfirm={handleConfirmReturnWarning}
            mode={returnWarningState?.mode}
            clientName={returnWarningState?.clientName}
            applicationCode={returnWarningState?.applicationCode}
            taskTitle={returnWarningState?.taskTitle}
            dueDate={returnWarningState?.dueDate}
            previousStatus={returnWarningState?.previousStatus}
            loading={returnWarningLoading}
          />
        </React.Suspense>
      )}

      {/* Return Status Alert Toast */}
      {returnStatusBanner && (
        <div
          className={`fixed bottom-5 right-5 z-50 rounded-2xl shadow-2xl p-4 max-w-md flex items-start gap-3 animate-in slide-in-from-bottom-5 duration-300 border ${
            returnStatusBanner.mode === 'revert'
              ? 'bg-slate-900 text-sky-50 border-sky-500/80'
              : 'bg-amber-950 text-amber-50 border-amber-600/80'
          }`}
        >
          {returnStatusBanner.mode === 'revert' ? (
            <RotateCcw className="w-6 h-6 text-sky-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-6 h-6 text-amber-400 shrink-0 mt-0.5 animate-bounce" />
          )}
          <div className="flex-1 min-w-0 text-xs">
            <h4
              className={`font-bold text-sm mb-0.5 ${
                returnStatusBanner.mode === 'revert' ? 'text-sky-300' : 'text-amber-200'
              }`}
            >
              {returnStatusBanner.mode === 'revert'
                ? 'Application Status Reverted'
                : 'Return Status Applied'}
            </h4>
            <p>
              Application <span className="font-mono font-bold text-white">{returnStatusBanner.appCode}</span> for{' '}
              <span className="font-bold text-white">{returnStatusBanner.clientName}</span>{' '}
              {returnStatusBanner.mode === 'revert' ? (
                <>
                  has been reverted back to{' '}
                  <span className="font-extrabold text-sky-300 underline">
                    {returnStatusBanner.targetStatus || 'Pending Collection'}
                  </span>{' '}
                  because the collection task was marked as uncompleted.
                </>
              ) : (
                <>
                  has been marked as{' '}
                  <span className="font-extrabold text-amber-300 underline">Returned</span> because
                  the collection task was completed.
                </>
              )}
            </p>
          </div>
          <button
            onClick={() => setReturnStatusBanner(null)}
            className={`transition cursor-pointer p-1 ${
              returnStatusBanner.mode === 'revert'
                ? 'text-sky-400 hover:text-white'
                : 'text-amber-400 hover:text-white'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
