import React, { useState, useMemo, useEffect } from 'react';
import {
  Users,
  Search,
  Plus,
  FolderOpen,
  Filter,
  ArrowUpDown,
  ExternalLink,
  ChevronRight,
  ChevronLeft,
  Calendar,
  Trash2,
  Sparkles,
  Camera,
  Loader2,
  Copy,
  Check,
  AlertTriangle,
} from 'lucide-react';
import { Client } from '../types';
import { STATUS_CONFIG } from '../utils/status';
import { ClientAvatar } from '../components/ClientAvatar';
import { ConfirmDeleteModal } from '../components/ConfirmDeleteModal';
import { api } from '../services/api';
import { useDebounce } from '../hooks/useDebounce';

interface ClientsViewProps {
  clients: Client[];
  loading: boolean;
  onOpenClient: (clientId: number) => void;
  onOpenNewClient: () => void;
  onOpenPassportScanner?: () => void;
  onOpenNewApplication?: (clientId: number, clientName: string) => void;
  searchFilter?: string;
  onRefreshData?: () => void;
}

export const ClientsView: React.FC<ClientsViewProps> = ({
  clients,
  loading,
  onOpenClient,
  onOpenNewClient,
  onOpenPassportScanner,
  onOpenNewApplication,
  searchFilter = '',
  onRefreshData,
}) => {
  const [localSearch, setLocalSearch] = useState(searchFilter);
  const debouncedSearch = useDebounce(localSearch, 300);
  const [selectedCountry, setSelectedCountry] = useState<string>('ALL');
  const [sortField, setSortField] = useState<'name' | 'id' | 'country' | 'created'>('id');
  const [sortAsc, setSortAsc] = useState<boolean>(false);
  const [clientToDelete, setClientToDelete] = useState<Client | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [driveModalClient, setDriveModalClient] = useState<Client | null>(null);
  const [driveUrlInput, setDriveUrlInput] = useState('');
  const [driveUrlError, setDriveUrlError] = useState<string | null>(null);
  const [savingDrive, setSavingDrive] = useState(false);
  const [copiedPassportId, setCopiedPassportId] = useState<number | null>(null);

  const handleCopyPassport = (e: React.MouseEvent, clientId: number, passportNumber?: string) => {
    e.stopPropagation();
    if (!passportNumber) return;
    navigator.clipboard.writeText(passportNumber);
    setCopiedPassportId(clientId);
    setTimeout(() => {
      setCopiedPassportId((prev) => (prev === clientId ? null : prev));
    }, 1800);
  };

  const formatTaskNameOnly = (rawTitle?: string | null, clientName?: string | null): string => {
    if (!rawTitle) return '—';
    let t = rawTitle.trim();

    // 1. Standard status-synced task patterns: "Delivery - Name", "Pending Collection - Name", "Upcoming Client - Name", "Rejected - Name"
    const standardMatch = t.match(/^(Delivery|Pending Collection|Upcoming Client|Rejected)\s*[-—:]\s*.+$/i);
    if (standardMatch) {
      return standardMatch[1];
    }

    // 2. Hotel Check-Out pattern: "Hotel Check-Out: Guest Name(s) (Hotel Name)"
    const hotelMatch = t.match(/^(Hotel Check-Out)\s*:\s*.*?\((.+)\)$/i);
    if (hotelMatch) {
      return `${hotelMatch[1]} (${hotelMatch[2]})`;
    }
    if (/^Hotel Check-Out\s*:/i.test(t)) {
      return 'Hotel Check-Out';
    }

    // 3. Follow-up pattern: "[Follow-up] Client Name: Actual Title"
    const followUpMatch = t.match(/^(\[Follow-up\])\s*[^:]+:\s*(.+)$/i);
    if (followUpMatch) {
      return `${followUpMatch[1]} ${followUpMatch[2].trim()}`;
    }

    // 4. Strip exact clientName if present with common separators
    if (clientName && clientName.trim()) {
      const escaped = clientName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t
        .replace(new RegExp(`\\s*[-—:|]\\s*${escaped}$`, 'i'), '')
        .replace(new RegExp(`^${escaped}\\s*[-—:|]\\s*`, 'i'), '')
        .replace(new RegExp(`\\s*\\(${escaped}\\)`, 'i'), '')
        .replace(new RegExp(`\\s+for\\s+${escaped}$`, 'i'), '')
        .trim();
    }

    return t || rawTitle.trim();
  };

  // Server & Client Pagination state
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [itemsPerPage, setItemsPerPage] = useState<number>(25);

  // Sync prop changes
  useEffect(() => {
    if (searchFilter !== undefined) {
      setLocalSearch(searchFilter);
    }
  }, [searchFilter]);

  // Reset to first page when search/filter/page-size changes
  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch, selectedCountry, sortField, sortAsc, itemsPerPage]);

  const handleDeleteClient = async () => {
    if (!clientToDelete) return;
    setDeleting(true);
    try {
      await api.deleteClient(clientToDelete.id);
      setClientToDelete(null);
      if (onRefreshData) {
        onRefreshData();
      }
    } catch (err) {
      console.error('Failed to delete client', err);
      setClientToDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  // Extract distinct countries
  const countries = useMemo(() => {
    const set = new Set<string>();
    clients.forEach((c) => {
      if (c.country) set.add(c.country);
    });
    return Array.from(set).sort();
  }, [clients]);

  // Filtered & Sorted clients
  const filteredClients = useMemo(() => {
    let result = [...clients];

    const query = debouncedSearch.toLowerCase().trim();
    if (query) {
      const queryClean = query.replace(/^#/, '');
      result = result.filter(
        (c) =>
          Boolean(
            (c.client_id && String(c.client_id).toLowerCase().includes(queryClean)) ||
            String(c.id) === queryClean ||
            (c.full_name && c.full_name.toLowerCase().includes(query)) ||
            (c.passport_number && c.passport_number.toLowerCase().includes(query)) ||
            (c.country && c.country.toLowerCase().includes(query)) ||
            (c.phone && c.phone.includes(query)) ||
            (c.email && c.email.toLowerCase().includes(query))
          )
      );
    }

    if (selectedCountry !== 'ALL') {
      result = result.filter((c) => c.country && c.country.toLowerCase() === selectedCountry.toLowerCase());
    }

    const getClientNumericSerial = (c: Client): number => {
      const raw = String(c.client_id || '').trim();
      if (/^\d+$/.test(raw)) {
        return parseInt(raw, 10);
      }
      const matches = raw.match(/\d+/g);
      if (matches && matches.length > 0) {
        const parsed = parseInt(matches[matches.length - 1], 10);
        if (!isNaN(parsed)) return parsed;
      }
      return Number(c.id) || 0;
    };

    result.sort((a, b) => {
      let cmp = 0;
      if (sortField === 'name') {
        cmp = (a.full_name || '').localeCompare(b.full_name || '');
      } else if (sortField === 'id') {
        const numDiff = getClientNumericSerial(a) - getClientNumericSerial(b);
        cmp =
          numDiff !== 0
            ? numDiff
            : String(a.client_id || '').localeCompare(String(b.client_id || ''), undefined, {
                numeric: true,
                sensitivity: 'base',
              }) || Number(a.id) - Number(b.id);
      } else if (sortField === 'country') {
        cmp = (a.country || '').localeCompare(b.country || '');
      } else if (sortField === 'created') {
        cmp =
          new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime() ||
          getClientNumericSerial(a) - getClientNumericSerial(b);
      }
      return sortAsc ? cmp : -cmp;
    });

    return result;
  }, [clients, debouncedSearch, selectedCountry, sortField, sortAsc]);

  // Paginated View Slice
  const totalItems = filteredClients.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / itemsPerPage));
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = Math.min(startIndex + itemsPerPage, totalItems);

  const paginatedClients = useMemo(() => {
    return filteredClients.slice(startIndex, startIndex + itemsPerPage);
  }, [filteredClients, startIndex, itemsPerPage]);

  const toggleSort = (field: 'name' | 'id' | 'country' | 'created') => {
    if (sortField === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortField(field);
      setSortAsc(field === 'id' || field === 'created' ? false : true);
    }
  };

  return (
    <div className="px-3 sm:px-5 py-4 sm:py-6 space-y-4 max-w-[1360px] mx-auto">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-sky-700" />
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">Clients Directory</h1>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage China visa clients, view linked cases, passport data, and next actions.
          </p>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          {onOpenPassportScanner && (
            <button
              onClick={onOpenPassportScanner}
              className="flex-1 sm:flex-initial justify-center px-3.5 py-2 bg-gradient-to-r from-slate-900 to-sky-950 hover:from-slate-800 hover:to-sky-900 text-sky-300 border border-sky-800/50 rounded-xl sm:rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
              title="Scan client passport with Tesseract OCR & ICAO 9303 MRZ engine"
            >
              <Camera className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span>Scan Passport</span>
            </button>
          )}

          <button
            onClick={onOpenNewClient}
            className="flex-1 sm:flex-initial justify-center px-4 py-2 bg-sky-700 hover:bg-sky-800 text-white rounded-xl sm:rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span>New Client</span>
          </button>
        </div>
      </div>

      {/* Search & Filter Bar */}
      <div className="bg-white p-3 sm:p-3.5 rounded-xl border border-slate-200 shadow-xs flex flex-col md:flex-row gap-3 items-center justify-between">
        <div className="relative w-full md:max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            placeholder="Search by name, passport number, Client ID..."
            className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-600"
          />
        </div>

        <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full md:w-auto justify-end">
          {/* Sort Order Dropdown (especially helpful on Mobile) */}
          <div className="flex items-center gap-1.5">
            <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 hidden sm:inline shrink-0" />
            <select
              value={`${sortField}-${sortAsc ? 'asc' : 'desc'}`}
              onChange={(e) => {
                const [field, dir] = e.target.value.split('-') as ['name' | 'id' | 'country' | 'created', 'asc' | 'desc'];
                setSortField(field);
                setSortAsc(dir === 'asc');
              }}
              aria-label="Sort clients"
              className="w-full sm:w-auto px-2.5 py-2 sm:py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 focus:outline-none"
            >
              <option value="id-desc">Sort: Client ID (Largest First)</option>
              <option value="id-asc">Sort: Client ID (Smallest First)</option>
              <option value="name-asc">Sort: Name (A–Z)</option>
              <option value="name-desc">Sort: Name (Z–A)</option>
              <option value="country-asc">Sort: Country (A–Z)</option>
              <option value="created-desc">Sort: Recently Added</option>
            </select>
          </div>

          {/* Country Filter */}
          <div className="flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-slate-400 hidden sm:inline shrink-0" />
            <select
              value={selectedCountry}
              onChange={(e) => setSelectedCountry(e.target.value)}
              aria-label="Filter by country"
              className="w-full sm:w-auto px-2.5 py-2 sm:py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 focus:outline-none"
            >
              <option value="ALL">All Countries ({clients.length})</option>
              {countries.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Clients Directory Container */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Mobile Card View (< 768px) */}
        <div className="md:hidden divide-y divide-slate-100">
          {loading && clients.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-slate-400">
              Loading clients from database...
            </div>
          ) : paginatedClients.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-slate-400">
              No clients found matching the search criteria.
            </div>
          ) : (
            paginatedClients.map((client) => {
              const activeApp = client.active_application;
              const statusConf = activeApp ? STATUS_CONFIG[activeApp.status] : null;
              const nextTask = client.next_task;
              const isCopied = copiedPassportId === client.id;

              return (
                <div
                  key={client.id}
                  onClick={() => onOpenClient(client.id)}
                  className="p-4 hover:bg-slate-50/80 active:bg-slate-100/60 transition cursor-pointer space-y-3"
                >
                  {/* Top Row: Avatar, Name, ID Badge, Status */}
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-center gap-3 min-w-0">
                      <ClientAvatar
                        name={client.full_name}
                        photoUrl={client.photo_url}
                        size="table"
                        allowPreview={true}
                        className="shadow-xs ring-2 ring-slate-200/80 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded-md bg-sky-50 text-sky-800 border border-sky-200/80">
                            #{client.client_id}
                          </span>
                          {client.country && (
                            <span className="text-[11px] font-medium text-slate-500 truncate">
                              {client.country}
                            </span>
                          )}
                        </div>
                        <h3 className="font-bold text-sm text-slate-900 truncate mt-1">
                          {client.full_name}
                        </h3>
                        {client.occupation && (
                          <p className="text-[11px] text-slate-500 truncate">{client.occupation}</p>
                        )}
                      </div>
                    </div>

                    {statusConf && activeApp ? (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold shrink-0 ${statusConf.bgClass} ${statusConf.textClass} ${statusConf.borderClass}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${statusConf.dotClass}`} />
                        {activeApp.status}
                      </span>
                    ) : onOpenNewApplication ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenNewApplication(client.id, client.full_name);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 hover:text-sky-900 border border-sky-200 text-[11px] font-semibold transition active:scale-95 shrink-0 cursor-pointer"
                        title={`Create new visa application for ${client.full_name}`}
                      >
                        <Plus className="w-3 h-3 shrink-0" />
                        <span>New Application</span>
                      </button>
                    ) : (
                      <span className="text-[10px] text-slate-400 italic shrink-0">No active case</span>
                    )}
                  </div>

                  {/* Middle Row: Passport Number (with 1-tap Copy) & Active Visa Info */}
                  <div className="grid grid-cols-2 gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs">
                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                        Passport No.
                      </span>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono font-bold text-slate-800 truncate">
                          {client.passport_number || '—'}
                        </span>
                        {client.passport_number && (
                          <button
                            type="button"
                            onClick={(e) => handleCopyPassport(e, client.id, client.passport_number)}
                            className={`p-1 rounded-md border transition ${
                              isCopied
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                : 'bg-white border-slate-200 text-slate-500 active:scale-95'
                            }`}
                            title="Copy Passport Number"
                          >
                            {isCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                        Visa Category
                      </span>
                      <span className="font-semibold text-slate-800 truncate block mt-0.5">
                        {activeApp ? activeApp.visa_type || 'China Visa' : '—'}
                      </span>
                    </div>
                  </div>

                  {/* Next Action / Task or Missing File / Missing Delivery Date Warning if present */}
                  {activeApp?.status === 'File Missing' &&
                  activeApp.notes &&
                  activeApp.notes.trim() !== '' &&
                  !/^(Status changed from .+ to .+|Visa application created)$/i.test(
                    activeApp.notes.trim()
                  ) ? (
                    <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg bg-rose-50 border border-rose-200/90 text-[11px]">
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-rose-600 block">
                          Missing File / Note
                        </span>
                        <span className="font-semibold text-rose-950 leading-snug break-words block mt-0.5">
                          {activeApp.notes.trim()}
                        </span>
                      </div>
                    </div>
                  ) : activeApp?.status === 'Online Review Completed' && !activeApp.delivery_date ? (
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-[11px]">
                      <span className="font-bold text-amber-900 flex items-center gap-1.5 truncate">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 animate-pulse shrink-0" />
                        <span>Delivery Date Not Set</span>
                      </span>
                      <span className="text-amber-800 font-semibold shrink-0 underline">
                        Set Date →
                      </span>
                    </div>
                  ) : nextTask ? (
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-50/70 border border-amber-200/70 text-[11px]">
                      <span className="font-medium text-amber-900 truncate">
                        {formatTaskNameOnly(nextTask.title, client.full_name)}
                      </span>
                      <span className="flex items-center gap-1 text-amber-700 font-mono shrink-0">
                        <Calendar className="w-3 h-3" />
                        {nextTask.due_date}
                      </span>
                    </div>
                  ) : null}

                  {/* Bottom Thumb-Friendly Action Row */}
                  <div
                    className="flex items-center justify-between gap-2 pt-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center gap-1.5">
                      {client.google_drive_url && (
                        <a
                          href={client.google_drive_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2.5 py-1.5 bg-amber-50 text-amber-800 border border-amber-200 rounded-lg text-[11px] font-semibold flex items-center gap-1"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          <span>Open Drive</span>
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDriveModalClient(client);
                          setDriveUrlInput(client.google_drive_url || '');
                        }}
                        className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-semibold flex items-center gap-1"
                      >
                        <FolderOpen className="w-3.5 h-3.5 text-amber-600" />
                        <span>{client.google_drive_url ? 'Edit Drive' : '+ Drive'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setClientToDelete(client);
                        }}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                        title="Delete Client"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenClient(client.id)}
                      className="px-3 py-1.5 bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200/80 rounded-lg text-xs font-bold flex items-center gap-1"
                    >
                      <span>Profile</span>
                      <ChevronRight className="w-3.5 h-3.5" />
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
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider text-[11px]">
              <tr>
                <th
                  onClick={() => toggleSort('id')}
                  className="py-3 px-3 cursor-pointer hover:bg-slate-100 transition whitespace-nowrap"
                >
                  <div className="flex items-center gap-1">
                    <span>ID</span>
                    <ArrowUpDown className="w-3 h-3 text-slate-400" />
                  </div>
                </th>
                <th
                  onClick={() => toggleSort('name')}
                  className="py-3 px-3 cursor-pointer hover:bg-slate-100 transition"
                >
                  <div className="flex items-center gap-1">
                    <span>Full Name</span>
                    <ArrowUpDown className="w-3 h-3 text-slate-400" />
                  </div>
                </th>
                <th className="py-3 px-3 whitespace-nowrap">Passport</th>
                <th
                  onClick={() => toggleSort('country')}
                  className="py-3 px-3 cursor-pointer hover:bg-slate-100 transition whitespace-nowrap"
                >
                  <div className="flex items-center gap-1">
                    <span>Country</span>
                    <ArrowUpDown className="w-3 h-3 text-slate-400" />
                  </div>
                </th>
                <th className="py-3 px-3 whitespace-nowrap">Active Visa</th>
                <th className="py-3 px-3 whitespace-nowrap">Current Status</th>
                <th className="py-3 px-3 whitespace-nowrap">Task</th>
                <th className="py-3 px-3 text-right whitespace-nowrap">Drive / Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && clients.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400">
                    Loading clients from database...
                  </td>
                </tr>
              ) : paginatedClients.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400">
                    No clients found matching the search criteria.
                  </td>
                </tr>
              ) : (
                paginatedClients.map((client) => {
                  const activeApp = client.active_application;
                  const statusConf = activeApp ? STATUS_CONFIG[activeApp.status] : null;
                  const nextTask = client.next_task;
                  const isCopied = copiedPassportId === client.id;

                  return (
                    <tr
                      key={client.id}
                      onClick={() => onOpenClient(client.id)}
                      className="hover:bg-slate-50/90 transition cursor-pointer group"
                    >
                      {/* Client ID */}
                      <td className="py-3 px-3 font-mono font-semibold text-slate-600 whitespace-nowrap text-xs">
                        {client.client_id}
                      </td>

                      {/* Full Name & Big Photo Preview */}
                      <td className="py-3 px-3 font-semibold text-slate-900 group-hover:text-sky-700 transition">
                        <div className="flex items-center gap-2.5">
                          <ClientAvatar
                            name={client.full_name}
                            photoUrl={client.photo_url}
                            size="table"
                            allowPreview={true}
                            className="shadow-sm ring-2 ring-slate-200/80 hover:ring-sky-500 transition shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="flex items-start gap-1.5 flex-wrap">
                              <span
                                title={client.full_name}
                                className="font-bold text-xs sm:text-sm text-slate-900 group-hover:text-sky-800 transition leading-snug block"
                              >
                                {(() => {
                                  const words = (client.full_name || 'Client').trim().split(/\s+/);
                                  if (words.length <= 1) {
                                    return <span className="block truncate max-w-[180px]">{words[0]}</span>;
                                  }
                                  const firstTwo = `${words[0]} ${words[1]}`;
                                  const isFirstTwoTooLong = firstTwo.length > 16 || words[0].length > 11;
                                  const firstLineWordCount = isFirstTwoTooLong ? 1 : 2;
                                  const line1 = words.slice(0, firstLineWordCount).join(' ');
                                  const restWords = words.slice(firstLineWordCount);

                                  if (restWords.length === 0) {
                                    return <span className="block truncate max-w-[180px]">{line1}</span>;
                                  }

                                  const line2 =
                                    restWords.length > 2
                                      ? `${restWords.slice(0, 2).join(' ')}…`
                                      : restWords.join(' ');

                                  return (
                                    <>
                                      <span className="block truncate max-w-[180px]">{line1}</span>
                                      <span className="block text-xs text-slate-700 group-hover:text-sky-800 truncate max-w-[180px]">
                                        {line2}
                                      </span>
                                    </>
                                  );
                                })()}
                              </span>
                              {client.application_count && client.application_count > 1 ? (
                                <span className="text-[10px] bg-slate-100 text-slate-600 px-1.5 py-0.2 rounded font-normal shrink-0 mt-0.5">
                                  {client.application_count} apps
                                </span>
                              ) : null}
                            </div>
                            {client.occupation && (
                              <div className="text-[11px] text-slate-500 font-normal truncate mt-0.5">
                                {client.occupation}
                              </div>
                            )}

                          </div>
                        </div>
                      </td>

                      {/* Passport */}
                      <td className="py-3 px-3 font-mono font-medium text-slate-700 whitespace-nowrap text-xs">
                        <div className="flex items-center gap-1">
                          <span>{client.passport_number}</span>
                          {client.passport_number && (
                            <button
                              type="button"
                              onClick={(e) => handleCopyPassport(e, client.id, client.passport_number)}
                              className={`p-1 rounded transition ${
                                isCopied
                                  ? 'text-emerald-600 bg-emerald-50'
                                  : 'text-slate-400 hover:text-sky-700 hover:bg-slate-100 opacity-0 group-hover:opacity-100'
                              }`}
                              title="Copy Passport Number"
                            >
                              {isCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            </button>
                          )}
                        </div>
                      </td>

                      {/* Country */}
                      <td className="py-3 px-3 text-slate-700 whitespace-nowrap text-xs">
                        {client.country}
                      </td>

                      {/* Active Visa Application */}
                      <td className="py-3 px-3 text-slate-800">
                        {activeApp ? (
                          <div>
                            <span className="font-medium text-slate-900 block truncate max-w-[170px] text-xs">
                              {activeApp.visa_type || 'China Visa'}
                            </span>
                            <span className="text-[11px] font-mono text-slate-400">
                              {activeApp.application_id}
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-400 italic text-xs">No active case</span>
                        )}
                      </td>

                      {/* Current Status */}
                      <td className="py-3 px-3 whitespace-nowrap">
                        {statusConf ? (
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${statusConf.bgClass} ${statusConf.textClass} ${statusConf.borderClass}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${statusConf.dotClass}`} />
                            {activeApp?.status}
                          </span>
                        ) : onOpenNewApplication ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenNewApplication(client.id, client.full_name);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 hover:text-sky-900 border border-sky-200 hover:border-sky-300 text-[11px] font-semibold transition active:scale-95 cursor-pointer"
                            title={`Create new visa application for ${client.full_name}`}
                          >
                            <Plus className="w-3 h-3 shrink-0" />
                            <span>New Application</span>
                          </button>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      {/* Next Task */}
                      <td className="py-3 px-3">
                        {activeApp?.status === 'Online Review Completed' && !activeApp.delivery_date ? (
                          <div
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 font-bold text-[11px]"
                            title="Online Review Completed without a scheduled Delivery Date"
                          >
                            <AlertTriangle className="w-3 h-3 text-amber-600 animate-pulse shrink-0" />
                            <span>Delivery Date Not Set</span>
                          </div>
                        ) : nextTask ? (
                          <div className="max-w-[160px]">
                            <span className="font-medium text-slate-800 truncate block text-xs">
                              {formatTaskNameOnly(nextTask.title, client.full_name)}
                            </span>
                            <div className="flex items-center gap-1 text-[10px] text-slate-500 mt-0.5">
                              <Calendar className="w-2.5 h-2.5 text-slate-400" />
                              <span>{nextTask.due_date}</span>
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400 text-xs">—</span>
                        )}
                      </td>

                      {/* Drive / Actions */}
                      <td className="py-2.5 px-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-2">
                          {client.google_drive_url ? (
                            <a
                              href={client.google_drive_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="p-1.5 text-amber-700 hover:text-amber-900 hover:bg-amber-50 rounded-lg transition"
                              title="Open Google Drive folder in new tab"
                            >
                              <FolderOpen className="w-4 h-4" />
                            </a>
                          ) : null}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              setDriveModalClient(client);
                              setDriveUrlInput(client.google_drive_url || '');
                            }}
                            className={`p-1.5 rounded-lg transition ${
                              client.google_drive_url
                                ? 'text-slate-500 hover:text-amber-800 hover:bg-amber-50'
                                : 'text-amber-600 hover:text-amber-800 hover:bg-amber-50 font-bold px-2 text-[11px] flex items-center gap-1'
                            }`}
                            title={client.google_drive_url ? 'Edit Google Drive Link' : 'Add Google Drive Link'}
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                            <span>{client.google_drive_url ? 'Edit Drive' : '+ Drive'}</span>
                          </button>
                          <button
                            onClick={() => onOpenClient(client.id)}
                            className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition"
                            title="Open Client Profile"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              setClientToDelete(client);
                            }}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition"
                            title="Delete Client Record"
                          >
                            <Trash2 className="w-4 h-4" />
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

        {/* Footer & Server-Side Pagination Bar */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 text-xs text-slate-600 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="font-medium">
              Showing {totalItems > 0 ? startIndex + 1 : 0}–{endIndex} of {totalItems} client records
            </span>
            <div className="flex items-center gap-1 text-slate-500">
              <label htmlFor="client-page-size" className="text-[11px]">Per page:</label>
              <select
                id="client-page-size"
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

      {/* Delete Client Modal */}
      <ConfirmDeleteModal
        isOpen={Boolean(clientToDelete)}
        title={`Delete Client ${clientToDelete?.full_name}?`}
        message={`Are you sure you want to permanently delete client profile ${clientToDelete?.full_name} (${clientToDelete?.client_id})? This will also remove all linked visa applications, internal tasks, and comments.`}
        confirmLabel="Delete Client Profile"
        loading={deleting}
        onConfirm={handleDeleteClient}
        onClose={() => setClientToDelete(null)}
      />

      {/* Quick Google Drive Link Add/Edit Modal */}
      {driveModalClient && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-in fade-in duration-150 cursor-pointer"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDriveModalClient(null);
          }}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 animate-in zoom-in-95 duration-150 cursor-default"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shrink-0 border border-amber-200">
                  <FolderOpen className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-base">Google Drive Folder Link</h3>
                  <p className="text-xs text-slate-500">
                    {driveModalClient.full_name} ({driveModalClient.client_id})
                  </p>
                </div>
              </div>
              <button
                onClick={() => setDriveModalClient(null)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg transition"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Google Drive / Folder URL
                </label>
                <input
                  type="url"
                  value={driveUrlInput}
                  onChange={(e) => {
                    setDriveUrlInput(e.target.value);
                    if (driveUrlError) setDriveUrlError(null);
                  }}
                  placeholder="https://drive.google.com/drive/folders/..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-600 font-mono"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Paste the shared Google Drive folder link containing client passports and documents.
                </p>
                {driveUrlError && (
                  <div className="mt-2 px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
                    {driveUrlError}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={savingDrive}
                onClick={() => {
                  setDriveUrlError(null);
                  setDriveModalClient(null);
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
                    await api.updateClient(driveModalClient.id, {
                      google_drive_url: driveUrlInput.trim() || null,
                    });
                    setDriveModalClient(null);
                    if (onRefreshData) onRefreshData();
                  } catch (err: any) {
                    console.error('Failed to update drive URL:', err);
                    setDriveUrlError('Could not update Google Drive link: ' + (err.message || 'Unknown error'));
                  } finally {
                    setSavingDrive(false);
                  }
                }}
                className="px-4 py-2 bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition flex items-center gap-1.5"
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
