import React, { useState, useMemo, useEffect } from 'react';
import {
  FileCheck2,
  Search,
  Filter,
  Plus,
  Calendar,
  ExternalLink,
  ChevronRight,
  ChevronLeft,
  Clock,
  User,
  CheckCircle2,
  Trash2,
  AlertTriangle,
  Layers,
  Copy,
  Check,
  FolderOpen,
  Loader2,
  Plane,
  Pencil,
  X,
  BellRing,
  Tag,
} from 'lucide-react';
import { VisaApplication, ALL_APPLICATION_STATUSES, VisaType, VisaRequirementTag } from '../types';
import { STATUS_CONFIG } from '../utils/status';
import {
  getMatchingRequirementTags,
  getRequirementTagTheme,
} from '../utils/requirementTags';
import {
  parseFlightSchedule,
  formatFlightDate,
  formatFlightTime24,
  stripFlightScheduleTags,
} from '../utils/flightSchedule';
import { ClientAvatar } from '../components/ClientAvatar';
import { BatchApplicationStatusModal } from '../components/BatchApplicationStatusModal';
import { useDebounce } from '../hooks/useDebounce';
import { api } from '../services/api';

interface ApplicationsViewProps {
  applications: VisaApplication[];
  loading: boolean;
  visaTypes: VisaType[];
  requirementTags?: VisaRequirementTag[];
  onOpenClient: (clientId: number) => void;
  onOpenNewApplication: () => void;
  onOpenStatusModal: (applicationId: number) => void;
  onOpenSettingsTags?: () => void;
  searchFilter?: string;
  onRefreshData?: () => void;
}

export const ApplicationsView: React.FC<ApplicationsViewProps> = ({
  applications,
  loading,
  visaTypes,
  requirementTags = [],
  onOpenClient,
  onOpenNewApplication,
  onOpenStatusModal,
  onOpenSettingsTags,
  searchFilter = '',
  onRefreshData,
}) => {
  const [localSearch, setLocalSearch] = useState(searchFilter);
  const debouncedSearch = useDebounce(localSearch, 300);
  const [selectedStatus, setSelectedStatus] = useState<string>('ACTIVE');
  const [selectedVisaType, setSelectedVisaType] = useState<string>('ALL');

  // Batch selection state
  const [selectedAppIds, setSelectedAppIds] = useState<number[]>([]);
  const [batchModalOpen, setBatchModalOpen] = useState(false);

  // Pagination state
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [itemsPerPage, setItemsPerPage] = useState<number>(25);

  const [appToDelete, setAppToDelete] = useState<VisaApplication | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedPassportAppId, setCopiedPassportAppId] = useState<number | null>(null);
  const [driveModalApp, setDriveModalApp] = useState<VisaApplication | null>(null);
  const [driveUrlInput, setDriveUrlInput] = useState<string>('');
  const [savingDrive, setSavingDrive] = useState<boolean>(false);
  const [driveUrlError, setDriveUrlError] = useState<string | null>(null);

  // Inline Visa Type editing state
  const [editingVisaTypeAppId, setEditingVisaTypeAppId] = useState<number | null>(null);
  const [savingVisaTypeAppId, setSavingVisaTypeAppId] = useState<number | null>(null);
  const [savedVisaTypeAppId, setSavedVisaTypeAppId] = useState<number | null>(null);
  const [localVisaTypeOverrides, setLocalVisaTypeOverrides] = useState<
    Record<number, { id: number; name: string }>
  >({});

  useEffect(() => {
    setLocalVisaTypeOverrides({});
  }, [applications]);

  const handleQuickUpdateVisaType = async (app: VisaApplication, newVisaTypeId: number) => {
    const currentVtId = localVisaTypeOverrides[app.id]?.id ?? app.visa_type_id;
    const targetVt = visaTypes.find((v) => Number(v.id) === Number(newVisaTypeId));
    setEditingVisaTypeAppId(null);

    if (!targetVt || Number(targetVt.id) === Number(currentVtId)) {
      return;
    }

    // Optimistic UI update
    setLocalVisaTypeOverrides((prev) => ({
      ...prev,
      [app.id]: { id: targetVt.id, name: targetVt.name },
    }));
    setSavingVisaTypeAppId(app.id);
    setActionError(null);

    try {
      await api.updateApplication(app.id, { visa_type_id: targetVt.id });
      setSavedVisaTypeAppId(app.id);
      setTimeout(() => {
        setSavedVisaTypeAppId((prev) => (prev === app.id ? null : prev));
      }, 1800);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      console.error('Failed to update visa type', err);
      setActionError(err.message || 'Failed to update visa category.');
      setLocalVisaTypeOverrides((prev) => {
        const next = { ...prev };
        delete next[app.id];
        return next;
      });
    } finally {
      setSavingVisaTypeAppId(null);
    }
  };

  const renderVisaCategoryControl = (app: VisaApplication, isCompact = false) => {
    const effectiveVtId = localVisaTypeOverrides[app.id]?.id ?? app.visa_type_id;
    const effectiveVtName =
      localVisaTypeOverrides[app.id]?.name ??
      app.visa_type_name ??
      visaTypes.find((v) => Number(v.id) === Number(effectiveVtId))?.name ??
      'China Visa';
    const isEditing = editingVisaTypeAppId === app.id;
    const isSaving = savingVisaTypeAppId === app.id;
    const isJustSaved = savedVisaTypeAppId === app.id;

    if (isEditing && visaTypes.length > 0) {
      return (
        <div
          className="inline-flex items-center gap-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <select
            autoFocus
            value={String(effectiveVtId)}
            onChange={(e) => handleQuickUpdateVisaType(app, Number(e.target.value))}
            onBlur={() => setEditingVisaTypeAppId((prev) => (prev === app.id ? null : prev))}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setEditingVisaTypeAppId(null);
              }
            }}
            aria-label="Change Visa Category"
            className="px-2.5 py-1 bg-white border-2 border-sky-500 rounded-lg text-xs font-semibold text-slate-900 shadow-xs focus:outline-none focus:ring-2 focus:ring-sky-500/20 cursor-pointer"
          >
            {visaTypes.map((vt) => (
              <option key={vt.id} value={String(vt.id)}>
                {vt.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setEditingVisaTypeAppId(null);
            }}
            title="Cancel"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      );
    }

    return (
      <button
        type="button"
        disabled={isSaving}
        onClick={(e) => {
          e.stopPropagation();
          setEditingVisaTypeAppId(app.id);
        }}
        title="Click to edit / change Visa Category"
        className={`group/vt inline-flex items-center gap-1.5 rounded-lg border transition text-left cursor-pointer ${
          isCompact
            ? 'px-2 py-0.5 mt-0.5 text-xs font-semibold bg-white hover:bg-sky-50 border-slate-200 hover:border-sky-300 text-slate-800 hover:text-sky-900'
            : 'px-2.5 py-1 text-xs font-semibold bg-slate-50/80 hover:bg-sky-50 border-transparent hover:border-sky-200 text-slate-800 hover:text-sky-900'
        }`}
      >
        <span className="truncate">{effectiveVtName}</span>
        {isSaving ? (
          <Loader2 className="w-3 h-3 text-sky-600 animate-spin shrink-0" />
        ) : isJustSaved ? (
          <Check className="w-3 h-3 text-emerald-600 shrink-0" />
        ) : (
          <Pencil
            className={`w-3 h-3 shrink-0 transition ${
              isCompact
                ? 'text-slate-400 group-hover/vt:text-sky-600'
                : 'text-slate-400 opacity-60 group-hover:opacity-100 group-hover/vt:text-sky-600'
            }`}
          />
        )}
      </button>
    );
  };

  const getAppRequirementTags = (app: VisaApplication): VisaRequirementTag[] => {
    const effectiveVtId = localVisaTypeOverrides[app.id]?.id ?? app.visa_type_id;
    const effectiveVtName =
      localVisaTypeOverrides[app.id]?.name ??
      app.visa_type_name ??
      visaTypes.find((v) => Number(v.id) === Number(effectiveVtId))?.name ??
      '';
    return getMatchingRequirementTags(
      {
        country: app.country,
        visa_type_id: effectiveVtId,
        visa_type_name: effectiveVtName,
      },
      requirementTags,
      visaTypes
    );
  };

  const renderDesktopReminderTags = (app: VisaApplication) => {
    const matchedTags = getAppRequirementTags(app);
    if (matchedTags.length === 0) return null;

    return (
      <div className="mt-1.5 flex flex-col items-start gap-1">
        {matchedTags.map((tag) => {
          const theme = getRequirementTagTheme(tag.color_theme);
          return (
            <div
              key={tag.id}
              title={tag.description || `${tag.tag_label} (Custom Requirement Reminder)`}
              className={`inline-flex flex-col items-start px-2 py-1 rounded-lg border shadow-2xs max-w-[235px] ${theme.badgeBg} ${theme.badgeBorder}`}
            >
              <div className={`inline-flex items-center gap-1 text-[11px] font-extrabold leading-tight ${theme.badgeText}`}>
                <BellRing className={`w-3 h-3 shrink-0 ${theme.iconColor}`} />
                <span className="truncate">{tag.tag_label}</span>
              </div>
              {tag.description && (
                <span className={`text-[10px] font-medium leading-snug mt-0.5 line-clamp-1 opacity-90 ${theme.badgeText}`}>
                  {tag.description}
                </span>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const renderMobileReminderTags = (app: VisaApplication) => {
    const matchedTags = getAppRequirementTags(app);
    if (matchedTags.length === 0) return null;

    return (
      <div className="space-y-1.5 pt-0.5">
        {matchedTags.map((tag) => {
          const theme = getRequirementTagTheme(tag.color_theme);
          return (
            <div
              key={tag.id}
              className={`px-3 py-2 rounded-xl border flex items-center gap-2 shadow-2xs ${theme.cardBg} ${theme.cardBorder}`}
            >
              <span
                className={`w-6 h-6 rounded-lg border flex items-center justify-center shrink-0 ${theme.badgeBg} ${theme.badgeBorder} ${theme.iconColor}`}
              >
                <BellRing className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className={`text-xs font-extrabold ${theme.badgeText}`}>
                    {tag.tag_label}
                  </span>
                  <span
                    className={`text-[9px] font-extrabold uppercase tracking-wider px-1.5 py-0.5 rounded border ${theme.badgeBg} ${theme.badgeText} ${theme.badgeBorder}`}
                  >
                    Requirement Reminder
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const handleCopyPassport = async (e: React.MouseEvent, appId: number, passportNumber?: string) => {
    e.stopPropagation();
    e.preventDefault();
    const clean = (passportNumber || '').trim();
    if (!clean) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(clean);
      } else {
        const textArea = document.createElement('textarea');
        textArea.value = clean;
        textArea.style.position = 'fixed';
        textArea.style.left = '-9999px';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        document.execCommand('copy');
        document.body.removeChild(textArea);
      }
    } catch {
      const textArea = document.createElement('textarea');
      textArea.value = clean;
      textArea.style.position = 'fixed';
      textArea.style.left = '-9999px';
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
    }
    setCopiedPassportAppId(appId);
    setTimeout(() => {
      setCopiedPassportAppId((prev) => (prev === appId ? null : prev));
    }, 1800);
  };

  const handleDeleteApplication = async () => {
    if (!appToDelete) return;
    setIsDeleting(true);
    setActionError(null);
    try {
      await api.deleteApplication(appToDelete.id);
      setAppToDelete(null);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      console.error('Failed to delete application', err);
      setActionError(err.message || 'Failed to delete application.');
    } finally {
      setIsDeleting(false);
    }
  };

  useEffect(() => {
    if (searchFilter !== undefined) {
      setLocalSearch(searchFilter);
    }
  }, [searchFilter]);

  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch, selectedStatus, selectedVisaType, itemsPerPage]);

  const activeCount = useMemo(() => applications.filter((a) => a.status !== 'Returned').length, [applications]);
  const returnedCount = useMemo(() => applications.filter((a) => a.status === 'Returned').length, [applications]);
  const missingDeliveryDateApps = useMemo(
    () =>
      applications.filter(
        (a) => a.status === 'Online Review Completed' && (!a.delivery_date || !String(a.delivery_date).trim())
      ),
    [applications]
  );

  const reminderTaggedAppsCount = useMemo(
    () =>
      applications.filter((a) => {
        if (a.status === 'Returned') return false;
        return getMatchingRequirementTags(
          {
            country: a.country,
            visa_type_id: localVisaTypeOverrides[a.id]?.id ?? a.visa_type_id,
            visa_type_name: localVisaTypeOverrides[a.id]?.name ?? a.visa_type_name,
          },
          requirementTags,
          visaTypes
        ).length > 0;
      }).length,
    [applications, requirementTags, visaTypes, localVisaTypeOverrides]
  );

  const filteredApps = useMemo(() => {
    let list = [...applications];

    const q = debouncedSearch.toLowerCase().trim();
    if (q) {
      const qClean = q.replace(/^#/, '');
      list = list.filter((a) => {
        const matchedTags = getMatchingRequirementTags(
          {
            country: a.country,
            visa_type_id: localVisaTypeOverrides[a.id]?.id ?? a.visa_type_id,
            visa_type_name: localVisaTypeOverrides[a.id]?.name ?? a.visa_type_name,
          },
          requirementTags,
          visaTypes
        );
        return (
          (a.client_code && String(a.client_code).toLowerCase().includes(qClean)) ||
          (a.client_id && String(a.client_id) === qClean) ||
          (a.application_id && a.application_id.toLowerCase().includes(q)) ||
          (a.client_name && a.client_name.toLowerCase().includes(q)) ||
          (a.passport_number && a.passport_number.toLowerCase().includes(q)) ||
          (a.country && a.country.toLowerCase().includes(q)) ||
          (a.visa_type_name && a.visa_type_name.toLowerCase().includes(q)) ||
          matchedTags.some((t) => t.tag_label.toLowerCase().includes(q))
        );
      });
    }

    if (selectedStatus === 'ACTIVE') {
      list = list.filter((a) => a.status !== 'Returned');
    } else if (selectedStatus === 'MISSING_DELIVERY_DATE') {
      list = list.filter(
        (a) => a.status === 'Online Review Completed' && (!a.delivery_date || !String(a.delivery_date).trim())
      );
    } else if (selectedStatus === 'HAS_REMINDER_TAG') {
      list = list.filter(
        (a) =>
          getMatchingRequirementTags(
            {
              country: a.country,
              visa_type_id: localVisaTypeOverrides[a.id]?.id ?? a.visa_type_id,
              visa_type_name: localVisaTypeOverrides[a.id]?.name ?? a.visa_type_name,
            },
            requirementTags,
            visaTypes
          ).length > 0
      );
    } else if (selectedStatus !== 'ALL') {
      list = list.filter((a) => a.status === selectedStatus);
    }

    if (selectedVisaType !== 'ALL') {
      list = list.filter((a) => String(a.visa_type_id) === selectedVisaType);
    }

    return list;
  }, [applications, debouncedSearch, selectedStatus, selectedVisaType, requirementTags, visaTypes, localVisaTypeOverrides]);

  const totalItems = filteredApps.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / itemsPerPage));
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = Math.min(startIndex + itemsPerPage, totalItems);

  const paginatedApps = useMemo(() => {
    return filteredApps.slice(startIndex, startIndex + itemsPerPage);
  }, [filteredApps, startIndex, itemsPerPage]);

  const selectedApplications = useMemo(() => {
    return applications.filter((a) => selectedAppIds.includes(a.id));
  }, [applications, selectedAppIds]);

  const isAllSelected = useMemo(() => {
    return paginatedApps.length > 0 && paginatedApps.every((a) => selectedAppIds.includes(a.id));
  }, [paginatedApps, selectedAppIds]);

  const handleToggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedAppIds((prev) => prev.filter((id) => !paginatedApps.some((a) => a.id === id)));
    } else {
      const pageIds = paginatedApps.map((a) => a.id);
      setSelectedAppIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const handleToggleSelectRow = (id: number) => {
    setSelectedAppIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2">
            <FileCheck2 className="w-5 h-5 text-emerald-700" />
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              China Visa Applications
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Monitor processing pipeline, status transitions, and scheduled delivery dates.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          {onOpenSettingsTags && (
            <button
              type="button"
              onClick={onOpenSettingsTags}
              title="Configure Custom Reminder Tags in Settings"
              className="px-3 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
            >
              <Tag className="w-3.5 h-3.5 text-amber-600" />
              <span className="hidden sm:inline">Reminder Tags</span>
              {requirementTags.filter((t) => Number(t.is_active) === 1).length > 0 && (
                <span className="text-[10px] font-bold bg-amber-200/80 text-amber-950 px-1.5 py-0.2 rounded-full">
                  {requirementTags.filter((t) => Number(t.is_active) === 1).length}
                </span>
              )}
            </button>
          )}

          <button
            onClick={onOpenNewApplication}
            className="px-4 py-2 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-xs sm:text-sm font-semibold shadow-xs flex items-center gap-1.5 transition active:scale-95"
          >
            <Plus className="w-4 h-4" />
            <span>New Application</span>
          </button>
        </div>
      </div>

      {actionError && (
        <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center justify-between">
          <span>{actionError}</span>
          <button onClick={() => setActionError(null)} className="font-bold underline ml-2">Dismiss</button>
        </div>
      )}

      {/* Persistent Reminder Banner for Online Review Completed Missing Delivery Date */}
      {missingDeliveryDateApps.length > 0 && (
        <div className="p-4 bg-amber-50 border border-amber-300 rounded-xl shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-100 border border-amber-300 text-amber-700 flex items-center justify-center shrink-0 mt-0.5">
              <AlertTriangle className="w-5 h-5 animate-pulse" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-xs sm:text-sm text-amber-950">
                  Delivery Date Reminder ({missingDeliveryDateApps.length} {missingDeliveryDateApps.length === 1 ? 'Application' : 'Applications'})
                </span>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-200/80 text-amber-900 border border-amber-300">
                  Action Needed
                </span>
              </div>
              <p className="text-xs text-amber-800 mt-0.5">
                {missingDeliveryDateApps.length === 1
                  ? `${missingDeliveryDateApps[0].client_name || '1 application'} (${missingDeliveryDateApps[0].application_id}) is marked "Online Review Completed" without a scheduled delivery date.`
                  : `${missingDeliveryDateApps.length} applications in "Online Review Completed" status still need a delivery date assigned.`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
            {missingDeliveryDateApps.length === 1 ? (
              <button
                type="button"
                onClick={() => onOpenStatusModal(missingDeliveryDateApps[0].id)}
                className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer active:scale-95"
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>Set Delivery Date Now</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() =>
                setSelectedStatus(
                  selectedStatus === 'MISSING_DELIVERY_DATE' ? 'ACTIVE' : 'MISSING_DELIVERY_DATE'
                )
              }
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                selectedStatus === 'MISSING_DELIVERY_DATE'
                  ? 'bg-amber-900 text-white border-amber-900'
                  : 'bg-white hover:bg-amber-100 text-amber-900 border-amber-300'
              }`}
            >
              {selectedStatus === 'MISSING_DELIVERY_DATE'
                ? 'Show All Active'
                : `Filter Missing Dates (${missingDeliveryDateApps.length})`}
            </button>
          </div>
        </div>
      )}

      {/* Filter / Search Bar */}
      <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs flex flex-col md:flex-row gap-3 items-center justify-between">
        <div className="relative w-full md:max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            placeholder="Search by Client ID, APP ID, client name, passport..."
            className="w-full pl-9 pr-4 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-600"
          />
        </div>

        <div className="flex items-center gap-2.5 w-full md:w-auto flex-wrap justify-end">
          {/* Active vs Returned quick toggle */}
          <div className="flex items-center p-0.5 bg-slate-100 rounded-lg text-xs font-semibold">
            <button
              type="button"
              onClick={() => setSelectedStatus('ACTIVE')}
              className={`px-3 py-1.5 rounded-md transition flex items-center gap-1.5 ${
                selectedStatus === 'ACTIVE'
                  ? 'bg-white shadow-xs text-slate-900 font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>Active Pipeline</span>
              <span className="text-[10px] bg-sky-100 text-sky-800 px-1.5 py-0.2 rounded-full font-bold">
                {activeCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedStatus('Returned')}
              className={`px-3 py-1.5 rounded-md transition flex items-center gap-1.5 ${
                selectedStatus === 'Returned'
                  ? 'bg-white shadow-xs text-emerald-900 font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>Returned</span>
              <span className="text-[10px] bg-emerald-100 text-emerald-800 px-1.5 py-0.2 rounded-full font-bold">
                {returnedCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedStatus('ALL')}
              className={`px-3 py-1.5 rounded-md transition ${
                selectedStatus === 'ALL'
                  ? 'bg-white shadow-xs text-slate-900 font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All ({applications.length})
            </button>
          </div>

          <select
            value={selectedStatus}
            onChange={(e) => setSelectedStatus(e.target.value)}
            className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 focus:outline-none"
          >
            <option value="ACTIVE">Active (Excluding Returned)</option>
            {reminderTaggedAppsCount > 0 && (
              <option value="HAS_REMINDER_TAG">
                🔔 Extra File Reminder Tags ({reminderTaggedAppsCount})
              </option>
            )}
            {missingDeliveryDateApps.length > 0 && (
              <option value="MISSING_DELIVERY_DATE">
                ⚠ Missing Delivery Date ({missingDeliveryDateApps.length})
              </option>
            )}
            <option value="ALL">All Statuses ({applications.length})</option>
            {ALL_APPLICATION_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st} {st === 'Returned' ? `(${returnedCount})` : ''}
              </option>
            ))}
          </select>

          <select
            value={selectedVisaType}
            onChange={(e) => setSelectedVisaType(e.target.value)}
            className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 focus:outline-none"
          >
            <option value="ALL">All Visa Types</option>
            {visaTypes.map((vt) => (
              <option key={vt.id} value={String(vt.id)}>
                {vt.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Floating Batch Action Bar */}
      {selectedAppIds.length > 0 && (
        <div className="bg-slate-900 text-white p-3.5 rounded-xl border border-slate-800 shadow-xl flex items-center justify-between gap-4 animate-in slide-in-from-top-2 duration-200">
          <div className="flex items-center gap-3">
            <span className="bg-sky-500/20 text-sky-300 border border-sky-400/30 text-xs font-bold px-2.5 py-1 rounded-full flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-sky-400" />
              <span>{selectedAppIds.length} Selected</span>
            </span>
            <span className="text-xs text-slate-300 hidden sm:inline">
              Simultaneously update processing status for all selected applications.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedAppIds([])}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-semibold transition cursor-pointer"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => setBatchModalOpen(true)}
              className="px-4 py-1.5 bg-sky-600 hover:bg-sky-700 text-white rounded-lg text-xs font-bold shadow-xs flex items-center gap-1.5 transition cursor-pointer active:scale-95"
            >
              <Layers className="w-4 h-4" />
              <span>Batch Update Status ({selectedAppIds.length})</span>
            </button>
          </div>
        </div>
      )}

      {/* Applications Container */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Mobile Card List (< 768px) */}
        <div className="md:hidden divide-y divide-slate-100">
          {paginatedApps.length > 0 && (
            <div className="px-4 py-2.5 bg-slate-50/90 border-b border-slate-200 flex items-center justify-between text-xs">
              <label className="flex items-center gap-2 font-semibold text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isAllSelected}
                  onChange={handleToggleSelectAll}
                  className="w-4 h-4 text-sky-600 rounded border-slate-300 focus:ring-sky-500 cursor-pointer"
                />
                <span>Select page ({paginatedApps.length})</span>
              </label>
              {selectedAppIds.length > 0 && (
                <span className="text-[11px] font-bold text-sky-700">
                  {selectedAppIds.length} selected
                </span>
              )}
            </div>
          )}

          {loading && applications.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-slate-400">
              Loading applications...
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-slate-400">
              {selectedStatus === 'ACTIVE'
                ? 'No active visa applications in progress.'
                : selectedStatus === 'Returned'
                ? 'No returned/completed applications found.'
                : 'No visa applications found.'}
            </div>
          ) : (
            paginatedApps.map((app) => {
              const statusConf = STATUS_CONFIG[app.status];
              const isSelected = selectedAppIds.includes(app.id);

              return (
                <div
                  key={app.id}
                  className={`p-3.5 space-y-3 transition ${
                    isSelected ? 'bg-sky-50/60' : 'hover:bg-slate-50/70'
                  }`}
                >
                  {/* Row 1: Checkbox + Client Code / Country + Status Pill (dedicated bar so status never crowds client name) */}
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleSelectRow(app.id)}
                        className="w-4 h-4 text-sky-600 rounded border-slate-300 focus:ring-sky-500 cursor-pointer shrink-0"
                      />
                      <span className="font-mono font-bold text-xs px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 shrink-0">
                        {app.client_code ? `#${app.client_code}` : app.application_id}
                      </span>
                      {app.country && (
                        <span className="text-xs font-medium text-slate-500 truncate">
                          {app.country}
                        </span>
                      )}
                    </label>

                    <div className="inline-flex items-center gap-1.5 shrink-0">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold shrink-0 ${statusConf.bgClass} ${statusConf.textClass} ${statusConf.borderClass}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${statusConf.dotClass}`} />
                        {app.status}
                      </span>

                      {app.status === 'File Missing' && (
                        app.google_drive_url ? (
                          <a
                            href={app.google_drive_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            title="Open Client Google Drive Folder"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 text-[11px] font-bold shadow-2xs transition cursor-pointer"
                          >
                            <FolderOpen className="w-3 h-3 text-amber-600 shrink-0" />
                            <span>Drive</span>
                            <ExternalLink className="w-2.5 h-2.5 text-amber-600/80 shrink-0" />
                          </a>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDriveModalApp(app);
                              setDriveUrlInput('');
                              setDriveUrlError(null);
                            }}
                            title="Add Google Drive Folder Link for Missing Files"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50/80 hover:bg-amber-100 text-amber-700 border border-dashed border-amber-300 text-[11px] font-bold transition cursor-pointer"
                          >
                            <FolderOpen className="w-3 h-3 text-amber-600 shrink-0" />
                            <span>+ Drive</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  {/* Row 2: Full-Width Client Identity (33:48 Avatar + Full Unobstructed Name + Passport Copy) */}
                  <div
                    onClick={() => onOpenClient(app.client_id)}
                    className="flex items-center gap-3.5 cursor-pointer"
                  >
                    <ClientAvatar
                      name={app.client_name || 'Client'}
                      photoUrl={app.client_photo_url}
                      size="table"
                      allowPreview={true}
                      className="shadow-xs ring-2 ring-slate-200/80 shrink-0"
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div
                        className="font-bold text-base text-slate-900 leading-snug break-words"
                        title={app.client_name || 'Client'}
                      >
                        {(() => {
                          const words = (app.client_name || 'Client').trim().split(/\s+/);
                          if (words.length <= 2) {
                            return <span className="block">{words.join(' ')}</span>;
                          }
                          const line1 = words.slice(0, 2).join(' ');
                          const line2 =
                            words.length > 4
                              ? `${words.slice(2, 4).join(' ')}…`
                              : words.slice(2, 4).join(' ');
                          return (
                            <>
                              <span className="block">{line1}</span>
                              <span className="block text-sm font-semibold text-slate-700">
                                {line2}
                              </span>
                            </>
                          );
                        })()}
                      </div>

                      <div className="flex items-center gap-1.5 text-xs text-slate-600 flex-wrap">
                        <span className="text-[11px] text-slate-400">Passport:</span>
                        <span className="font-mono text-slate-800 font-bold">
                          {app.passport_number || '—'}
                        </span>
                        {app.passport_number && (
                          <button
                            type="button"
                            onClick={(e) => handleCopyPassport(e, app.id, app.passport_number)}
                            className={`p-1 rounded-md border transition cursor-pointer ${
                              copiedPassportAppId === app.id
                                ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                                : 'text-slate-500 bg-white border-slate-200 hover:text-sky-700 hover:bg-slate-50'
                            }`}
                            title="Copy Passport Number"
                          >
                            {copiedPassportAppId === app.id ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Row 3: Visa Type & Delivery Date (or Smart Missing File Note / Smart Upcoming Flight Schedule) */}
                  {(() => {
                    const isFileMissing = app.status === 'File Missing';
                    const isUpcoming = app.status === 'Upcoming';
                    const rawComment = stripFlightScheduleTags(app.notes).trim();
                    const fileMissingComment =
                      isFileMissing &&
                      rawComment !== '' &&
                      !/^(Status changed from .+ to .+|Visa application created)$/i.test(rawComment)
                        ? rawComment
                        : null;

                    if (isFileMissing) {
                      return (
                        <div className="p-2.5 rounded-xl bg-rose-50/60 border border-rose-200/80 text-xs space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                                Visa Category
                              </span>
                              {renderVisaCategoryControl(app, true)}
                            </div>
                            <span className="font-mono text-[11px] font-semibold text-slate-500 bg-white/90 px-2 py-0.5 rounded-md border border-rose-200/60 shrink-0">
                              {app.application_id}
                            </span>
                          </div>

                          {fileMissingComment ? (
                            <button
                              type="button"
                              onClick={() => onOpenStatusModal(app.id)}
                              className="w-full text-left flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg bg-white hover:bg-rose-50 border border-rose-200/90 text-rose-900 shadow-2xs transition active:scale-[0.99] cursor-pointer"
                            >
                              <div className="flex items-start gap-1.5 min-w-0">
                                <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                                <div className="min-w-0">
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-rose-600 block">
                                    Missing File / Comment
                                  </span>
                                  <p className="text-xs font-semibold text-rose-950 leading-snug break-words mt-0.5">
                                    {fileMissingComment}
                                  </p>
                                </div>
                              </div>
                              <span className="text-[10px] font-bold text-rose-700 bg-rose-100/80 px-1.5 py-0.5 rounded shrink-0">
                                Edit
                              </span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onOpenStatusModal(app.id)}
                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/80 hover:bg-rose-50 border border-dashed border-rose-300 text-[11px] font-semibold text-rose-700 transition cursor-pointer"
                            >
                              <span className="flex items-center gap-1.5 truncate">
                                <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                                <span>No missing file note yet</span>
                              </span>
                              <span className="underline shrink-0">+ Add Note</span>
                            </button>
                          )}
                        </div>
                      );
                    }

                    if (isUpcoming) {
                      const flight = parseFlightSchedule(app.notes, app.delivery_date);
                      return (
                        <div className="p-2.5 rounded-xl bg-sky-50/80 border border-sky-200 text-xs space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                                Visa Category
                              </span>
                              {renderVisaCategoryControl(app, true)}
                            </div>
                            <span className="font-mono text-[11px] font-semibold text-slate-500 bg-white/90 px-2 py-0.5 rounded-md border border-sky-200/70 shrink-0">
                              {app.application_id}
                            </span>
                          </div>

                          {flight.hasFlightInfo ? (
                            <button
                              type="button"
                              onClick={() => onOpenStatusModal(app.id)}
                              className="w-full text-left rounded-xl bg-white hover:bg-sky-50/60 border border-sky-300 border-l-4 border-l-sky-600 p-2.5 shadow-xs transition active:scale-[0.99] cursor-pointer space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2 pb-1 border-b border-slate-100">
                                <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-sky-800">
                                  <Plane className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                                  <span>Upcoming Flight Schedule</span>
                                </span>
                                <span className="text-[10px] font-bold text-sky-700 bg-sky-100 px-1.5 py-0.5 rounded">
                                  Edit
                                </span>
                              </div>

                              {(flight.departureDate || flight.departureTime) && (
                                <div className="flex items-center justify-between gap-2 pt-0.5">
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 text-white text-[10px] font-extrabold tracking-wider uppercase shrink-0">
                                    <Plane className="w-2.5 h-2.5 text-sky-300" />
                                    <span>DEP</span>
                                  </span>
                                  <div className="flex items-center gap-1.5 flex-wrap justify-end">
                                    <span className="font-bold text-xs text-slate-800">
                                      {formatFlightDate(flight.departureDate)}
                                    </span>
                                    {flight.departureTime && (
                                      <span className="font-mono font-extrabold text-[11px] px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-900 border border-slate-300">
                                        {formatFlightTime24(flight.departureTime)}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              )}

                              {(flight.arrivalDate || flight.arrivalTime) && (
                                <div className="flex items-center justify-between gap-2 pt-0.5">
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-600 text-white text-[10px] font-extrabold tracking-wider uppercase shrink-0">
                                    <Plane className="w-2.5 h-2.5 text-white rotate-45" />
                                    <span>ARR</span>
                                  </span>
                                  <div className="flex items-center gap-1.5 flex-wrap justify-end">
                                    <span className="font-extrabold text-xs text-sky-950">
                                      {formatFlightDate(flight.arrivalDate)}
                                    </span>
                                    {flight.arrivalTime && (
                                      <span className="font-mono font-extrabold text-[11px] px-1.5 py-0.5 rounded-md bg-sky-100 text-sky-950 border border-sky-300">
                                        {formatFlightTime24(flight.arrivalTime)}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onOpenStatusModal(app.id)}
                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/90 hover:bg-sky-50 border border-dashed border-sky-300 text-[11px] font-semibold text-sky-700 transition cursor-pointer"
                            >
                              <span className="flex items-center gap-1.5 truncate">
                                <Plane className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                                <span>Flight schedule not set (Optional)</span>
                              </span>
                              <span className="underline shrink-0">+ Set Flight</span>
                            </button>
                          )}
                        </div>
                      );
                    }

                    return (
                      <div className="grid grid-cols-2 gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs">
                        <div>
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                            Visa Category
                          </span>
                          {renderVisaCategoryControl(app, true)}
                        </div>
                        <div>
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                            Delivery Date
                          </span>
                          {app.delivery_date ? (
                            <span className="inline-flex items-center gap-1 text-emerald-800 font-semibold mt-0.5">
                              <Calendar className="w-3 h-3 text-emerald-600" />
                              {String(app.delivery_date).slice(0, 10)}
                            </span>
                          ) : app.status === 'Online Review Completed' ? (
                            <button
                              type="button"
                              onClick={() => onOpenStatusModal(app.id)}
                              title="Delivery date not set! Click to schedule delivery date"
                              className="inline-flex items-center gap-1 text-amber-800 bg-amber-100 hover:bg-amber-200 border border-amber-300 px-2 py-0.5 rounded-md font-bold text-[11px] mt-0.5 transition cursor-pointer"
                            >
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 animate-pulse shrink-0" />
                              <span>Set Delivery Date</span>
                            </button>
                          ) : (
                            <span className="text-slate-400 block mt-0.5">—</span>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Smart Custom Reminder Tags Banner on Mobile Card */}
                  {renderMobileReminderTags(app)}

                  {/* Row 4: Action Buttons */}
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => onOpenStatusModal(app.id)}
                      className="flex-1 py-2 px-3 bg-sky-700 hover:bg-sky-800 text-white rounded-xl text-xs font-bold shadow-2xs transition active:scale-95 text-center cursor-pointer"
                    >
                      Update Status
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenClient(app.client_id)}
                      className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1 transition cursor-pointer"
                    >
                      <span>Profile</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setAppToDelete(app)}
                      className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition cursor-pointer"
                      title="Delete Application"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table View (>= 768px) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider">
              <tr>
                <th className="py-3 px-3.5 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={isAllSelected}
                    onChange={handleToggleSelectAll}
                    className="w-4 h-4 text-sky-600 rounded border-slate-300 focus:ring-sky-500 cursor-pointer"
                    title="Select / Deselect all on current page"
                  />
                </th>
                <th className="py-3 px-4">Client Name</th>
                <th className="py-3 px-4 whitespace-nowrap">Passport Number</th>
                <th className="py-3 px-4">Visa Category</th>
                <th className="py-3 px-4 whitespace-nowrap">Current Status</th>
                <th className="py-3 px-4 whitespace-nowrap">Delivery Date</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && applications.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    Loading applications...
                  </td>
                </tr>
              ) : filteredApps.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    {selectedStatus === 'ACTIVE'
                      ? 'No active visa applications in progress.'
                      : selectedStatus === 'Returned'
                      ? 'No returned/completed applications found.'
                      : 'No visa applications found.'}
                  </td>
                </tr>
              ) : (
                paginatedApps.map((app) => {
                  const statusConf = STATUS_CONFIG[app.status];
                  const isSelected = selectedAppIds.includes(app.id);

                  return (
                    <tr
                      key={app.id}
                      className={`transition group ${
                        isSelected ? 'bg-sky-50/60 hover:bg-sky-50' : 'hover:bg-slate-50/90'
                      }`}
                    >
                      {/* Selection Checkbox */}
                      <td className="py-3.5 px-3.5 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleSelectRow(app.id)}
                          className="w-4 h-4 text-sky-600 rounded border-slate-300 focus:ring-sky-500 cursor-pointer"
                        />
                      </td>

                      {/* Client Photo, Name & Passport */}
                      <td className="py-3.5 px-4 font-semibold text-slate-900">
                        <div className="flex items-center gap-3">
                          <ClientAvatar
                            name={app.client_name || 'Client'}
                            photoUrl={app.client_photo_url}
                            size="table"
                            allowPreview={true}
                            className="shadow-sm ring-2 ring-slate-200/80 hover:ring-sky-500 transition shrink-0 cursor-pointer"
                          />
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => onOpenClient(app.client_id)}
                              title={app.client_name || 'Client'}
                              className="font-bold text-sm text-slate-900 group-hover:text-sky-800 hover:underline transition block text-left leading-snug cursor-pointer"
                            >
                              {(() => {
                                const words = (app.client_name || 'Client').trim().split(/\s+/);
                                if (words.length <= 2) {
                                  return <span className="block truncate max-w-[180px]">{words.join(' ')}</span>;
                                }
                                const line1 = words.slice(0, 2).join(' ');
                                const line2 =
                                  words.length > 4
                                    ? `${words.slice(2, 4).join(' ')}…`
                                    : words.slice(2, 4).join(' ');
                                return (
                                  <>
                                    <span className="block truncate max-w-[180px]">{line1}</span>
                                    <span className="block text-xs text-slate-700 group-hover:text-sky-800 truncate max-w-[180px]">
                                      {line2}
                                    </span>
                                  </>
                                );
                              })()}
                            </button>
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-0.5 flex-wrap">
                              <span className="font-mono text-slate-400">{app.client_code}</span>
                              {app.country && (
                                <>
                                  <span>•</span>
                                  <span className="text-slate-600 font-medium">{app.country}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Passport */}
                      <td className="py-3.5 px-4 font-mono font-medium text-slate-700 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span>{app.passport_number}</span>
                          {app.passport_number && (
                            <button
                              type="button"
                              onClick={(e) => handleCopyPassport(e, app.id, app.passport_number)}
                              className={`p-1 rounded-md transition cursor-pointer ${
                                copiedPassportAppId === app.id
                                  ? 'text-emerald-600 bg-emerald-50'
                                  : 'text-slate-400 hover:text-sky-700 hover:bg-slate-100'
                              }`}
                              title="Copy Passport Number"
                            >
                              {copiedPassportAppId === app.id ? (
                                <Check className="w-3.5 h-3.5" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                        </div>
                      </td>

                      {/* Visa Type + Custom Reminder Tags */}
                      <td className="py-3.5 px-4 font-medium text-slate-800 align-middle">
                        {renderVisaCategoryControl(app, false)}
                        {renderDesktopReminderTags(app)}
                      </td>

                      {/* Status */}
                      <td className="py-3.5 px-4 whitespace-nowrap align-middle">
                        <div className="inline-flex items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold ${statusConf.bgClass} ${statusConf.textClass} ${statusConf.borderClass}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${statusConf.dotClass}`} />
                            {app.status}
                          </span>

                          {app.status === 'File Missing' && (
                            app.google_drive_url ? (
                              <a
                                href={app.google_drive_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                title="Open Client Google Drive Folder"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 text-[11px] font-bold shadow-2xs transition cursor-pointer"
                              >
                                <FolderOpen className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                <span>Drive</span>
                                <ExternalLink className="w-2.5 h-2.5 text-amber-600/80 shrink-0" />
                              </a>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDriveModalApp(app);
                                  setDriveUrlInput('');
                                  setDriveUrlError(null);
                                }}
                                title="Add Google Drive Folder Link for Missing Files"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-amber-50/80 hover:bg-amber-100 text-amber-700 border border-dashed border-amber-300 text-[11px] font-bold transition cursor-pointer"
                              >
                                <FolderOpen className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                <span>+ Drive</span>
                              </button>
                            )
                          )}
                        </div>

                        {app.status === 'Upcoming' &&
                          (() => {
                            const flight = parseFlightSchedule(app.notes, app.delivery_date);
                            if (!flight.hasFlightInfo) return null;
                            return (
                              <div
                                onClick={() => onOpenStatusModal(app.id)}
                                title="Click to update flight departure & arrival schedule"
                                className="mt-2 rounded-xl bg-gradient-to-br from-sky-50/95 via-white to-sky-50/90 hover:from-sky-100/80 hover:to-sky-50 border border-sky-300 border-l-4 border-l-sky-600 px-2.5 py-2 min-w-[225px] max-w-[275px] whitespace-normal leading-snug cursor-pointer transition-all shadow-xs hover:shadow-md space-y-1.5"
                              >
                                {(flight.departureDate || flight.departureTime) && (
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 text-white text-[10px] font-extrabold tracking-wider uppercase shrink-0">
                                      <Plane className="w-2.5 h-2.5 text-sky-300 shrink-0" />
                                      <span>DEP</span>
                                    </span>
                                    <div className="flex items-center gap-1.5 justify-end">
                                      <span className="font-bold text-xs text-slate-800 whitespace-nowrap">
                                        {formatFlightDate(flight.departureDate)}
                                      </span>
                                      {flight.departureTime && (
                                        <span className="font-mono font-extrabold text-[11px] px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-900 border border-slate-300 whitespace-nowrap">
                                          {formatFlightTime24(flight.departureTime)}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                )}
                                {(flight.arrivalDate || flight.arrivalTime) && (
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-600 text-white text-[10px] font-extrabold tracking-wider uppercase shrink-0 shadow-2xs">
                                      <Plane className="w-2.5 h-2.5 text-white rotate-45 shrink-0" />
                                      <span>ARR</span>
                                    </span>
                                    <div className="flex items-center gap-1.5 justify-end">
                                      <span className="font-extrabold text-xs text-sky-950 whitespace-nowrap">
                                        {formatFlightDate(flight.arrivalDate)}
                                      </span>
                                      {flight.arrivalTime && (
                                        <span className="font-mono font-extrabold text-[11px] px-1.5 py-0.5 rounded-md bg-sky-100 text-sky-950 border border-sky-300 whitespace-nowrap">
                                          {formatFlightTime24(flight.arrivalTime)}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                        {app.status === 'File Missing' &&
                          (() => {
                            const cleanMissingNote = stripFlightScheduleTags(app.notes).trim();
                            if (
                              !cleanMissingNote ||
                              /^(Status changed from .+ to .+|Visa application created)$/i.test(cleanMissingNote)
                            ) {
                              return null;
                            }
                            return (
                              <div
                                onClick={() => onOpenStatusModal(app.id)}
                                title={`Missing file note: ${cleanMissingNote}`}
                                className="mt-1.5 text-[11px] font-medium text-rose-800 bg-rose-50/90 hover:bg-rose-100/80 border border-rose-200/80 rounded-lg px-2.5 py-1 max-w-[240px] whitespace-normal leading-snug break-words cursor-pointer transition"
                              >
                                {cleanMissingNote}
                              </div>
                            );
                          })()}
                      </td>

                      {/* Delivery Date */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {app.delivery_date && app.status !== 'Upcoming' ? (
                          <div className="inline-flex items-center gap-1.5 text-emerald-800 font-semibold bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                            <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                            <span>{String(app.delivery_date).slice(0, 10)}</span>
                          </div>
                        ) : app.status === 'Online Review Completed' ? (
                          <button
                            type="button"
                            onClick={() => onOpenStatusModal(app.id)}
                            title="Warning: Delivery date is missing for Online Review Completed. Click to set delivery date."
                            className="inline-flex items-center gap-1.5 text-amber-900 font-bold bg-amber-50 hover:bg-amber-100 px-2.5 py-1 rounded-lg border border-amber-300 shadow-2xs transition cursor-pointer active:scale-95"
                          >
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 animate-pulse shrink-0" />
                            <span>Not Set • Set Date</span>
                          </button>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenStatusModal(app.id)}
                            className="px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded-lg text-xs font-semibold shadow-2xs transition"
                          >
                            Update Status
                          </button>
                          <button
                            type="button"
                            onClick={() => setAppToDelete(app)}
                            className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                            title="Delete Application"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenClient(app.client_id)}
                            className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg"
                            title="View Client Profile"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Footer & Pagination Bar */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 text-xs text-slate-600 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="font-medium">
              Showing {totalItems > 0 ? startIndex + 1 : 0}–{endIndex} of {totalItems} applications
              {selectedStatus === 'ACTIVE' && ` (Active pipeline)`}
            </span>
            <div className="flex items-center gap-1 text-slate-500">
              <label htmlFor="app-page-size" className="text-[11px]">Per page:</label>
              <select
                id="app-page-size"
                value={itemsPerPage}
                onChange={(e) => setItemsPerPage(Number(e.target.value))}
                className="bg-white border border-slate-300 rounded px-1.5 py-0.5 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-sky-500 cursor-pointer"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-1.5 self-end sm:self-center">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white text-slate-700 font-medium rounded-lg border border-slate-300 shadow-2xs transition flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>

            <span className="px-2 py-1 text-slate-600 font-semibold font-mono text-[11px]">
              Page {currentPage} of {totalPages}
            </span>

            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white text-slate-700 font-medium rounded-lg border border-slate-300 shadow-2xs transition flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Delete Application Confirmation Modal */}
      {appToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-slate-100 space-y-4">
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="font-bold text-slate-900 text-base">Delete Visa Application?</h3>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Are you sure you want to permanently delete application{' '}
                  <strong className="font-mono text-slate-800">{appToDelete.application_id}</strong> for{' '}
                  <strong className="text-slate-800">{appToDelete.client_name || 'Client'}</strong>?
                </p>
                <p className="text-[11px] text-rose-600 font-medium bg-rose-50 p-2 rounded border border-rose-100 mt-2">
                  Warning: This will also remove associated tasks, comments, and status audit history.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setAppToDelete(null)}
                className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-semibold transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleDeleteApplication}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-semibold shadow-xs transition flex items-center gap-1.5 disabled:opacity-50"
              >
                {isDeleting ? (
                  <span>Deleting...</span>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Application</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Application Status Modal */}
      <BatchApplicationStatusModal
        isOpen={batchModalOpen}
        onClose={() => setBatchModalOpen(false)}
        selectedApplications={selectedApplications}
        onSuccess={() => {
          setSelectedAppIds([]);
          if (onRefreshData) onRefreshData();
        }}
      />

      {/* Quick Google Drive Link Modal for File Missing Status */}
      {driveModalApp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-slate-100 space-y-4">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                <FolderOpen className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="font-bold text-slate-900 text-base">Client Google Drive Folder</h3>
                <p className="text-xs text-slate-500">
                  Link the shared Google Drive folder for{' '}
                  <strong className="text-slate-800">{driveModalApp.client_name || 'Client'}</strong> to check or upload missing files.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Google Drive Folder URL
              </label>
              <input
                type="url"
                value={driveUrlInput}
                onChange={(e) => setDriveUrlInput(e.target.value)}
                placeholder="https://drive.google.com/drive/folders/..."
                autoFocus
                className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-300 focus:ring-2 focus:ring-sky-500/20 focus:border-sky-600 outline-none"
              />
              {driveUrlError && (
                <div className="mt-2 px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
                  {driveUrlError}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={savingDrive}
                onClick={() => {
                  setDriveUrlError(null);
                  setDriveModalApp(null);
                }}
                className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-semibold transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingDrive}
                onClick={async () => {
                  setSavingDrive(true);
                  setDriveUrlError(null);
                  try {
                    await api.updateClient(driveModalApp.client_id, {
                      google_drive_url: driveUrlInput.trim() || undefined,
                    });
                    setDriveModalApp(null);
                    if (onRefreshData) onRefreshData();
                  } catch (err: any) {
                    setDriveUrlError('Could not save Google Drive link: ' + (err.message || 'Unknown error'));
                  } finally {
                    setSavingDrive(false);
                  }
                }}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition flex items-center gap-1.5"
              >
                {savingDrive ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <span>Save Drive Link</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
