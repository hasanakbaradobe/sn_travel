import React, { useState, useMemo, useEffect } from 'react';
import {
  Building2,
  Plus,
  Search,
  Calendar,
  BedDouble,
  Clock,
  Sparkles,
  FileText,
  MapPin,
  ChevronRight,
  Eye,
  Settings,
  LayoutGrid,
  List,
  DollarSign,
  ArrowRightLeft,
  ArrowRight,
  Users,
  UserPlus,
  CheckCircle2,
  LogOut,
  X,
  ArrowUpDown,
  Trash2,
  AlertTriangle,
  Loader2,
} from 'lucide-react';
import { HotelBooking, HotelBookingStatus, Client, Hotel } from '../types';
import { ClientAvatar } from '../components/ClientAvatar';
import { api } from '../services/api';
import { NewHotelBookingModal } from '../components/NewHotelBookingModal';
import { HotelBookingDetailModal } from '../components/HotelBookingDetailModal';
import {
  getBookingPriceString,
  parseHotelPriceInput,
  getBookingStaySegments,
  getBookingGuests,
  calculateStayNights,
  getSegmentTimingState,
  formatHotelDateShort,
  getCheckoutCountdownInfo,
} from '../utils/hotelPrice';
import { getLocalDateString } from '../utils/date';

interface HotelsViewProps {
  clients: Client[];
  hotels: Hotel[];
  onOpenClient: (clientId: number) => void;
  onOpenSettingsHotels?: () => void;
  searchFilter?: string;
  onRefreshData?: () => void;
}

type DateQuickFilter = 'all' | 'active' | 'today' | 'upcoming_checkout' | 'multi_hotel' | 'shared_room';
type SortByOption = 'checkout_asc' | 'checkin_desc' | 'newest' | 'price_desc';

export const HotelsView: React.FC<HotelsViewProps> = ({
  clients = [],
  hotels = [],
  onOpenClient,
  onOpenSettingsHotels,
  searchFilter = '',
  onRefreshData,
}) => {
  const [bookings, setBookings] = useState<HotelBooking[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatingStatusId, setUpdatingStatusId] = useState<number | null>(null);
  const [searchTerm, setSearchTerm] = useState(searchFilter);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [hotelFilterId, setHotelFilterId] = useState<string>('all');
  const [dateFilter, setDateFilter] = useState<DateQuickFilter>('active');
  const [sortBy, setSortBy] = useState<SortByOption>('checkout_asc');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');

  // Modals & Quick Action Deep Links
  const [newBookingModalOpen, setNewBookingModalOpen] = useState(false);
  const [selectedBooking, setSelectedBooking] = useState<HotelBooking | null>(null);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [openChangeHotelDirectly, setOpenChangeHotelDirectly] = useState(false);
  const [openAddRoommateDirectly, setOpenAddRoommateDirectly] = useState(false);
  const [openQuickPaymentDirectly, setOpenQuickPaymentDirectly] = useState(false);
  const [selectedBookingIds, setSelectedBookingIds] = useState<number[]>([]);
  const [batchDeleteModalOpen, setBatchDeleteModalOpen] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);

  const todayStr = getLocalDateString();

  const fetchBookings = async (silent: boolean = false) => {
    try {
      if (!silent && bookings.length === 0) {
        setLoading(true);
      }
      const data = await api.getHotelBookings();
      setBookings(data);
      setSelectedBooking((prev) => (prev ? data.find((x) => x.id === prev.id) || prev : null));
    } catch (err) {
      console.error('Failed to load hotel bookings', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchBookings(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (searchFilter) {
      setSearchTerm(searchFilter);
    }
  }, [searchFilter]);

  // Quick 1-Click Status Update Directly from Card / Table
  const handleQuickStatusUpdate = async (
    e: React.MouseEvent,
    booking: HotelBooking,
    nextStatus: HotelBookingStatus
  ) => {
    e.stopPropagation();
    if (updatingStatusId === booking.id || booking.status === nextStatus) return;
    try {
      setUpdatingStatusId(booking.id);
      await api.updateHotelBooking(booking.id, { status: nextStatus });
      await fetchBookings(true);
      if (onRefreshData) onRefreshData();
    } catch (err) {
      console.error('Failed to update status', err);
    } finally {
      setUpdatingStatusId(null);
    }
  };

  // Metrics & KPI Counts
  const activeStaysCount = useMemo(() => {
    return bookings.filter((b) => {
      const inDate = b.check_in_date ? String(b.check_in_date).slice(0, 10) : '';
      const outDate = b.check_out_date ? String(b.check_out_date).slice(0, 10) : '';
      return inDate <= todayStr && outDate >= todayStr && b.status !== 'Cancelled' && b.status !== 'Checked Out';
    }).length;
  }, [bookings, todayStr]);

  const upcomingCheckoutsCount = useMemo(() => {
    return bookings.filter((b) => {
      const outDate = b.check_out_date ? String(b.check_out_date).slice(0, 10) : '';
      return outDate >= todayStr && b.status !== 'Cancelled' && b.status !== 'Checked Out';
    }).length;
  }, [bookings, todayStr]);

  const todayCheckoutsCount = useMemo(() => {
    return bookings.filter((b) => {
      const segs = getBookingStaySegments(b);
      const hasEventToday =
        b.check_out_date === todayStr ||
        b.check_in_date === todayStr ||
        segs.some((s) => s.check_in_date === todayStr || s.check_out_date === todayStr);
      return hasEventToday && b.status !== 'Cancelled' && b.status !== 'Checked Out';
    }).length;
  }, [bookings, todayStr]);

  const multiHotelOrSharedCount = useMemo(() => {
    return bookings.filter((b) => {
      const segs = getBookingStaySegments(b);
      const guests = getBookingGuests(b);
      return segs.length > 1 || guests.length > 1;
    }).length;
  }, [bookings]);

  // Filtered & Sorted Bookings
  const filteredBookings = useMemo(() => {
    const filtered = bookings.filter((b) => {
      const segs = getBookingStaySegments(b);
      const guests = getBookingGuests(b);

      // Search term across all guests and all hotel segments
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase().trim();
        const matchesClient = (b.client_name || '').toLowerCase().includes(q);
        const matchesPassport = (b.passport_number || '').toLowerCase().includes(q);
        const matchesHotel = (b.hotel_name || '').toLowerCase().includes(q);
        const matchesRef = b.booking_reference.toLowerCase().includes(q);
        const matchesComment = (b.comment || '').toLowerCase().includes(q);
        const matchesRoom = (b.room_type_name || '').toLowerCase().includes(q);
        const matchesAnyGuest = guests.some(
          (g) =>
            (g.client_name || '').toLowerCase().includes(q) ||
            (g.passport_number || '').toLowerCase().includes(q) ||
            (g.client_code || '').toLowerCase().includes(q)
        );
        const matchesAnySegment = segs.some(
          (s) =>
            (s.hotel_name || '').toLowerCase().includes(q) ||
            (s.hotel_city || '').toLowerCase().includes(q) ||
            (s.room_type_name || '').toLowerCase().includes(q) ||
            (s.note || '').toLowerCase().includes(q)
        );
        if (
          !matchesClient &&
          !matchesPassport &&
          !matchesHotel &&
          !matchesRef &&
          !matchesComment &&
          !matchesRoom &&
          !matchesAnyGuest &&
          !matchesAnySegment
        ) {
          return false;
        }
      }

      // Status Filter
      if (statusFilter !== 'all' && b.status !== statusFilter) {
        return false;
      }

      // Partner Hotel Filter (matches primary hotel OR any segment hotel)
      if (hotelFilterId !== 'all') {
        const targetHotelId = Number(hotelFilterId);
        const matchesHotelId =
          b.hotel_id === targetHotelId || segs.some((s) => Number(s.hotel_id) === targetHotelId);
        if (!matchesHotelId) return false;
      }

      // Quick Operational Filter
      const inDate = b.check_in_date ? String(b.check_in_date).slice(0, 10) : '';
      const outDate = b.check_out_date ? String(b.check_out_date).slice(0, 10) : '';

      if (dateFilter === 'active') {
        if (inDate > todayStr || outDate < todayStr || b.status === 'Cancelled' || b.status === 'Checked Out') {
          return false;
        }
      } else if (dateFilter === 'upcoming_checkout') {
        if (outDate < todayStr || b.status === 'Checked Out' || b.status === 'Cancelled') {
          return false;
        }
      } else if (dateFilter === 'today') {
        const hasSegmentEventToday = segs.some(
          (s) => s.check_in_date === todayStr || s.check_out_date === todayStr
        );
        if (inDate !== todayStr && outDate !== todayStr && !hasSegmentEventToday) {
          return false;
        }
      } else if (dateFilter === 'multi_hotel') {
        if (segs.length <= 1) return false;
      } else if (dateFilter === 'shared_room') {
        if (guests.length <= 1) return false;
      }

      return true;
    });

    // Apply Sort
    return [...filtered].sort((a, b) => {
      if (sortBy === 'checkout_asc') {
        // Put active/upcoming checkouts first in chronological order, and Checked Out / Cancelled at bottom
        const aDone = a.status === 'Checked Out' || a.status === 'Cancelled' ? 1 : 0;
        const bDone = b.status === 'Checked Out' || b.status === 'Cancelled' ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone;
        return String(a.check_out_date).localeCompare(String(b.check_out_date));
      }
      if (sortBy === 'checkin_desc') {
        return String(b.check_in_date).localeCompare(String(a.check_in_date));
      }
      if (sortBy === 'price_desc') {
        const aPrice = parseHotelPriceInput(getBookingPriceString(a)).total || 0;
        const bPrice = parseHotelPriceInput(getBookingPriceString(b)).total || 0;
        return bPrice - aPrice;
      }
      // newest
      return b.id - a.id;
    });
  }, [bookings, searchTerm, statusFilter, hotelFilterId, dateFilter, sortBy, todayStr]);

  const isAllVisibleSelected = useMemo(() => {
    return (
      filteredBookings.length > 0 &&
      filteredBookings.every((b) => selectedBookingIds.includes(b.id))
    );
  }, [filteredBookings, selectedBookingIds]);

  const handleToggleSelectBooking = (id: number, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setSelectedBookingIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleToggleSelectAllVisible = () => {
    if (isAllVisibleSelected) {
      const visibleSet = new Set(filteredBookings.map((b) => b.id));
      setSelectedBookingIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      const visibleIds = filteredBookings.map((b) => b.id);
      setSelectedBookingIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const handleConfirmBatchDelete = async () => {
    if (selectedBookingIds.length === 0 || batchDeleting) return;
    try {
      setBatchDeleting(true);
      await api.batchDeleteHotelBookings(selectedBookingIds);
      setSelectedBookingIds([]);
      setBatchDeleteModalOpen(false);
      await fetchBookings(true);
      if (onRefreshData) onRefreshData();
    } catch (err) {
      console.error('Failed to batch delete hotel bookings', err);
    } finally {
      setBatchDeleting(false);
    }
  };

  const handleOpenDetail = (
    booking: HotelBooking,
    options?: { changeHotel?: boolean; addRoommate?: boolean; quickPayment?: boolean }
  ) => {
    setSelectedBooking(booking);
    setOpenChangeHotelDirectly(Boolean(options?.changeHotel));
    setOpenAddRoommateDirectly(Boolean(options?.addRoommate));
    setOpenQuickPaymentDirectly(Boolean(options?.quickPayment));
    setDetailModalOpen(true);
  };

  const hasActiveFilters =
    Boolean(searchTerm.trim()) ||
    statusFilter !== 'all' ||
    hotelFilterId !== 'all' ||
    dateFilter !== 'all';

  const handleClearFilters = () => {
    setSearchTerm('');
    setStatusFilter('all');
    setHotelFilterId('all');
    setDateFilter('all');
  };

  const getStatusBadge = (status: HotelBookingStatus) => {
    switch (status) {
      case 'Confirmed':
        return 'bg-blue-50 text-blue-700 border-blue-200';
      case 'Checked In':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'Checked Out':
        return 'bg-slate-100 text-slate-700 border-slate-200';
      case 'Cancelled':
        return 'bg-rose-50 text-rose-700 border-rose-200';
      default:
        return 'bg-slate-100 text-slate-700 border-slate-200';
    }
  };

  const getCountdownBadgeStyle = (tone: string) => {
    switch (tone) {
      case 'overdue':
        return 'bg-rose-100 text-rose-800 border-rose-300';
      case 'today':
        return 'bg-amber-100 text-amber-950 border-amber-300 animate-pulse';
      case 'tomorrow':
        return 'bg-amber-50 text-amber-800 border-amber-200';
      case 'soon':
        return 'bg-teal-50 text-teal-800 border-teal-200';
      case 'upcoming':
        return 'bg-sky-50 text-sky-800 border-sky-200';
      case 'done':
        return 'bg-slate-100 text-slate-600 border-slate-200';
      case 'cancelled':
        return 'bg-rose-50 text-rose-700 border-rose-200';
      default:
        return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-5">
      {/* Top Banner / Title */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-teal-700 text-white flex items-center justify-center shadow-sm shrink-0">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                Hotel Booking & Customer Assignments
              </h1>
              <p className="text-xs sm:text-sm text-slate-500">
                Manage single or shared rooms, multi-hotel date changes on one card, and automatic Calendar & Task check-outs.
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {onOpenSettingsHotels && (
            <button
              onClick={onOpenSettingsHotels}
              title="Manage Hotel Partners & Room Types in Settings"
              className="px-3.5 py-2.5 bg-white border border-slate-200 text-slate-700 hover:text-teal-800 hover:border-teal-400 rounded-xl text-xs sm:text-sm font-semibold transition flex items-center gap-2 shadow-2xs cursor-pointer"
            >
              <Settings className="w-4 h-4 text-slate-500" />
              <span className="hidden sm:inline">Hotel & Room Settings</span>
            </button>
          )}

          <button
            onClick={() => setNewBookingModalOpen(true)}
            className="px-4 py-2.5 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs sm:text-sm font-semibold shadow-sm hover:shadow transition flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Assign Hotel</span>
          </button>
        </div>
      </div>

      {/* Interactive KPI Filter Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <button
          type="button"
          onClick={() => setDateFilter((prev) => (prev === 'active' ? 'all' : 'active'))}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            dateFilter === 'active'
              ? 'bg-teal-50/70 border-teal-500 ring-2 ring-teal-500/20 shadow-sm'
              : 'bg-white border-slate-200 hover:border-teal-300 shadow-2xs'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Active Stays</span>
            <span className="w-8 h-8 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center border border-teal-100">
              <BedDouble className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-black text-slate-900 mt-2">{activeStaysCount}</div>
          <span className="text-[11px] text-teal-700 font-semibold">
            {dateFilter === 'active' ? 'Filtering active stays • Click to reset' : 'Currently in hotel (Click to filter)'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setDateFilter((prev) => (prev === 'today' ? 'all' : 'today'))}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            dateFilter === 'today'
              ? 'bg-amber-50/80 border-amber-500 ring-2 ring-amber-500/20 shadow-sm'
              : 'bg-white border-slate-200 hover:border-amber-300 shadow-2xs'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Today&apos;s Activity</span>
            <span className="w-8 h-8 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center border border-amber-100">
              <Clock className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-black text-slate-900 mt-2">{todayCheckoutsCount}</div>
          <span className="text-[11px] text-amber-700 font-semibold">
            {dateFilter === 'today' ? 'Filtering today • Click to reset' : 'Check-ins / Check-outs today'}
          </span>
        </button>

        <button
          type="button"
          onClick={() =>
            setDateFilter((prev) => (prev === 'upcoming_checkout' ? 'all' : 'upcoming_checkout'))
          }
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            dateFilter === 'upcoming_checkout'
              ? 'bg-emerald-50/80 border-emerald-500 ring-2 ring-emerald-500/20 shadow-sm'
              : 'bg-white border-slate-200 hover:border-emerald-300 shadow-2xs'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Upcoming Check-outs</span>
            <span className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center border border-emerald-100">
              <Calendar className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-black text-slate-900 mt-2">{upcomingCheckoutsCount}</div>
          <span className="text-[11px] text-emerald-700 font-semibold">
            {dateFilter === 'upcoming_checkout'
              ? 'Filtering upcoming • Click to reset'
              : 'Synced with Agency Calendar'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setDateFilter((prev) => (prev === 'multi_hotel' ? 'all' : 'multi_hotel'))}
          className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
            dateFilter === 'multi_hotel' || dateFilter === 'shared_room'
              ? 'bg-indigo-50/80 border-indigo-500 ring-2 ring-indigo-500/20 shadow-sm'
              : 'bg-white border-slate-200 hover:border-indigo-300 shadow-2xs'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">
              Hotel Changes & Shared
            </span>
            <span className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center border border-indigo-100">
              <ArrowRightLeft className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-black text-slate-900 mt-2">{multiHotelOrSharedCount}</div>
          <span className="text-[11px] text-indigo-700 font-semibold">
            {hotels.length} Partner Hotels configured
          </span>
        </button>
      </div>

      {/* Operator Toolbar: Search, Quick Filter Chips, Hotel Filter, Status Filter, Sort & View Mode */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
          {/* Search Input */}
          <div className="relative flex-1 max-w-full lg:max-w-md">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search client name, passport, hotel, room, reference, notes..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-8 py-2 bg-slate-50 hover:bg-white focus:bg-white border border-slate-200 rounded-xl text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 transition"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded-md"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Right Controls: Partner Hotel Dropdown, Status Dropdown, Sort Dropdown, View Switcher */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Filter by Partner Hotel */}
            <select
              value={hotelFilterId}
              onChange={(e) => setHotelFilterId(e.target.value)}
              className="px-3 py-2 bg-slate-50 hover:bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500"
            >
              <option value="all">All Partner Hotels ({hotels.length})</option>
              {hotels.map((h) => (
                <option key={h.id} value={String(h.id)}>
                  {h.name} {h.city ? `(${h.city})` : ''}
                </option>
              ))}
            </select>

            {/* Filter by Status */}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 bg-slate-50 hover:bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500"
            >
              <option value="all">All Statuses</option>
              <option value="Confirmed">Confirmed</option>
              <option value="Checked In">Checked In</option>
              <option value="Checked Out">Checked Out</option>
              <option value="Cancelled">Cancelled</option>
            </select>

            {/* Sort By */}
            <div className="relative flex items-center">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortByOption)}
                className="pl-7 pr-3 py-2 bg-slate-50 hover:bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500"
              >
                <option value="checkout_asc">Sort: Check-out Soonest</option>
                <option value="checkin_desc">Sort: Check-in Date</option>
                <option value="newest">Sort: Newest Created</option>
                <option value="price_desc">Sort: Highest Total Paid</option>
              </select>
            </div>

            {/* Grid / Table View Toggle */}
            <div className="flex items-center border border-slate-200 rounded-xl overflow-hidden bg-slate-50 p-0.5 ml-auto sm:ml-0">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                title="Card Grid View"
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  viewMode === 'grid'
                    ? 'bg-white text-teal-800 shadow-2xs font-bold'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                title="Compact Table View"
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  viewMode === 'table'
                    ? 'bg-white text-teal-800 shadow-2xs font-bold'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Quick Filter Pills Row */}
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
            <button
              type="button"
              onClick={() => setDateFilter('all')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                dateFilter === 'all'
                  ? 'bg-slate-900 text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              All ({bookings.length})
            </button>
            <button
              type="button"
              onClick={() => setDateFilter('active')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                dateFilter === 'active'
                  ? 'bg-teal-700 text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              Active Stays ({activeStaysCount})
            </button>
            <button
              type="button"
              onClick={() => setDateFilter('today')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                dateFilter === 'today'
                  ? 'bg-amber-700 text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              Today ({todayCheckoutsCount})
            </button>
            <button
              type="button"
              onClick={() => setDateFilter('upcoming_checkout')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                dateFilter === 'upcoming_checkout'
                  ? 'bg-emerald-700 text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              Upcoming Check-outs ({upcomingCheckoutsCount})
            </button>
            <button
              type="button"
              onClick={() => setDateFilter('multi_hotel')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer flex items-center gap-1 ${
                dateFilter === 'multi_hotel'
                  ? 'bg-indigo-700 text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <ArrowRightLeft className="w-3 h-3" />
              <span>Multi-Hotel Cards</span>
            </button>
            <button
              type="button"
              onClick={() => setDateFilter('shared_room')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer flex items-center gap-1 ${
                dateFilter === 'shared_room'
                  ? 'bg-teal-800 text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <Users className="w-3 h-3" />
              <span>Shared Rooms</span>
            </button>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleClearFilters}
              className="text-xs font-bold text-rose-600 hover:text-rose-800 px-2.5 py-1 rounded-lg hover:bg-rose-50 transition whitespace-nowrap shrink-0 cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      </div>

      {/* Bookings Display */}
      {loading && bookings.length === 0 ? (
        <div className="p-12 text-center bg-white rounded-2xl border border-slate-200">
          <div className="inline-block animate-spin w-6 h-6 border-2 border-teal-700 border-t-transparent rounded-full mb-2"></div>
          <p className="text-xs text-slate-500">Loading hotel reservations...</p>
        </div>
      ) : filteredBookings.length === 0 ? (
        <div className="p-12 text-center bg-white rounded-2xl border border-slate-200 space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-teal-50 text-teal-700 flex items-center justify-center mx-auto">
            <Building2 className="w-6 h-6" />
          </div>
          <h3 className="font-bold text-slate-900 text-base">No Hotel Bookings Found</h3>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            {hasActiveFilters
              ? 'No reservations matched your active search or filters.'
              : 'Assign a hotel to one or more customers. Their check-out date will automatically sync with the Agency Calendar and create a staff task.'}
          </p>
          <div className="flex items-center justify-center gap-2">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition cursor-pointer"
              >
                Clear All Filters
              </button>
            )}
            <button
              type="button"
              onClick={() => setNewBookingModalOpen(true)}
              className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-semibold shadow-sm inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Assign Hotel</span>
            </button>
          </div>
        </div>
      ) : viewMode === 'grid' ? (
        /* GRID VIEW */
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredBookings.map((b) => {
            const segments = getBookingStaySegments(b);
            const guests = getBookingGuests(b);
            const isMultiHotel = segments.length > 1;
            const totalNights = calculateStayNights(b.check_in_date, b.check_out_date);
            const countdown = getCheckoutCountdownInfo(b.check_in_date, b.check_out_date, todayStr, b.status);
            const priceStr = getBookingPriceString(b);
            const parsedPrice = parseHotelPriceInput(priceStr);

            // Determine the currently active hotel segment (if today falls inside one) or the latest segment
            const activeSeg =
              segments.find((s, idx) => getSegmentTimingState(s, todayStr, idx === segments.length - 1) === 'current') ||
              segments[segments.length - 1];

            const isSelected = selectedBookingIds.includes(b.id);

            return (
              <div
                key={b.id}
                onClick={() => handleOpenDetail(b)}
                className={`bg-white rounded-2xl border p-4 sm:p-5 shadow-2xs hover:shadow-md transition cursor-pointer flex flex-col justify-between group ${
                  isSelected
                    ? 'border-teal-600 ring-2 ring-teal-500/20 bg-teal-50/20'
                    : countdown.tone === 'overdue'
                    ? 'border-rose-300 hover:border-rose-400'
                    : countdown.tone === 'today'
                    ? 'border-amber-300 hover:border-amber-400'
                    : 'border-slate-200 hover:border-teal-400'
                }`}
              >
                <div className="space-y-3.5">
                  {/* Card Top Header: Active Hotel + City + Status & Urgency Countdown */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => handleToggleSelectBooking(b.id)}
                          title="Select booking for batch action"
                          className="w-4 h-4 text-teal-600 rounded border-slate-300 focus:ring-teal-500 cursor-pointer shrink-0"
                        />
                        <div className="w-7 h-7 rounded-lg bg-teal-50 text-teal-700 border border-teal-100 flex items-center justify-center shrink-0">
                          <Building2 className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-bold text-slate-900 text-sm group-hover:text-teal-800 transition truncate">
                            {activeSeg?.hotel_name || b.hotel_name}
                          </h3>
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                            {(activeSeg?.hotel_city || b.hotel_city) && (
                              <span className="flex items-center gap-0.5 truncate">
                                <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                                {activeSeg?.hotel_city || b.hotel_city}
                              </span>
                            )}
                            <span className="text-slate-300">•</span>
                            <span className="font-mono text-[10px] text-slate-400">{b.booking_reference}</span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${getStatusBadge(
                          b.status
                        )}`}
                      >
                        {b.status}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${getCountdownBadgeStyle(
                          countdown.tone
                        )}`}
                      >
                        {countdown.shortLabel}
                      </span>
                    </div>
                  </div>

                  {/* Section 1: Customers in This Room (with direct + Client button & clickable profile link) */}
                  <div className="p-3 bg-slate-50/90 rounded-xl border border-slate-200/80 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-extrabold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                        <Users className="w-3 h-3 text-teal-700" />
                        <span>
                          {guests.length > 1 ? `Room Guests (${guests.length} Clients)` : 'Assigned Client'}
                        </span>
                      </span>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenDetail(b, { addRoommate: true });
                        }}
                        title="Assign another client to share this same room"
                        className="px-2 py-0.5 rounded-md bg-white hover:bg-teal-50 text-teal-800 border border-slate-200 hover:border-teal-300 text-[10px] font-bold flex items-center gap-1 transition shadow-2xs cursor-pointer"
                      >
                        <UserPlus className="w-2.5 h-2.5 text-teal-700" />
                        <span>+ Client</span>
                      </button>
                    </div>

                    <div className="space-y-2">
                      {guests.map((guest, idx) => (
                        <div
                          key={guest.client_id}
                          className="flex items-center justify-between gap-2 min-w-0 bg-white p-2 rounded-lg border border-slate-200/70"
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <ClientAvatar
                              fullName={guest.client_name || 'Client'}
                              photoUrl={guest.client_photo_url}
                              size="sm"
                              className="ring-1 ring-slate-300 shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenClient(guest.client_id);
                                  }}
                                  title="Open Client Profile"
                                  className="font-bold text-xs text-slate-900 hover:text-teal-700 hover:underline truncate text-left cursor-pointer"
                                >
                                  {guest.client_name}
                                </button>
                                {guests.length > 1 && (
                                  <span
                                    className={`text-[9px] font-extrabold px-1.5 py-0.2 rounded shrink-0 ${
                                      idx === 0
                                        ? 'bg-teal-700 text-white'
                                        : 'bg-slate-100 text-slate-700 border border-slate-200'
                                    }`}
                                  >
                                    {idx === 0 ? 'Primary' : `#${idx + 1}`}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono truncate">
                                {guest.passport_number || guest.client_code || 'No Passport'}
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Section 2: Stay Dates & Hotel Journey Timeline (Supports Single or Multi-Hotel on Same Card) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[10px] font-extrabold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                        <Calendar className="w-3 h-3 text-indigo-700" />
                        <span>
                          {isMultiHotel ? `Hotel Stay Timeline (${segments.length} Hotels)` : 'Stay Schedule & Room'}
                        </span>
                      </span>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenDetail(b, { changeHotel: true });
                        }}
                        title="Assign a different hotel by check-in & check-out date on this same card"
                        className="px-2 py-0.5 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-[10px] font-bold flex items-center gap-1 transition cursor-pointer"
                      >
                        <ArrowRightLeft className="w-2.5 h-2.5 text-indigo-600" />
                        <span>+ Change Hotel</span>
                      </button>
                    </div>

                    {isMultiHotel ? (
                      <div className="p-2.5 rounded-xl bg-indigo-50/40 border border-indigo-200/80 space-y-2">
                        <div className="flex items-center justify-between text-[11px] pb-1.5 border-b border-indigo-100">
                          <span className="font-bold text-indigo-950">
                            {formatHotelDateShort(b.check_in_date)} → {formatHotelDateShort(b.check_out_date, true)}
                          </span>
                          <span className="font-bold text-indigo-800 bg-white px-2 py-0.5 rounded border border-indigo-200 text-[10px]">
                            Total {totalNights} {totalNights === 1 ? 'Night' : 'Nights'}
                          </span>
                        </div>

                        {/* Connected Step-by-Step Multi-Hotel Timeline */}
                        <div className="space-y-1.5">
                          {segments.map((seg, idx) => {
                            const segNights = calculateStayNights(seg.check_in_date, seg.check_out_date);
                            const timing = getSegmentTimingState(seg, todayStr, idx === segments.length - 1);
                            return (
                              <div
                                key={seg.id}
                                className={`p-2 rounded-lg border text-[11px] transition ${
                                  timing === 'current'
                                    ? 'bg-white border-teal-400 shadow-2xs'
                                    : timing === 'past'
                                    ? 'bg-slate-50/80 border-slate-200/80 text-slate-500'
                                    : 'bg-white/95 border-indigo-100'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1.5">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span
                                      className={`px-1.5 py-0.2 rounded text-[10px] font-extrabold shrink-0 ${
                                        timing === 'current'
                                          ? 'bg-teal-700 text-white'
                                          : timing === 'past'
                                          ? 'bg-slate-200 text-slate-700'
                                          : 'bg-indigo-100 text-indigo-800'
                                      }`}
                                    >
                                      #{idx + 1}
                                    </span>
                                    <span className="font-bold text-slate-900 truncate" title={seg.hotel_name}>
                                      {seg.hotel_name}
                                    </span>
                                    {timing === 'current' && (
                                      <span className="text-[9px] font-extrabold px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800">
                                        Current
                                      </span>
                                    )}
                                  </div>
                                  <span className="text-[10px] font-bold text-teal-800 bg-teal-50 px-1.5 py-0.2 rounded border border-teal-200 shrink-0">
                                    {segNights}N
                                  </span>
                                </div>

                                <div className="flex items-center justify-between gap-2 mt-1 text-[10px] text-slate-600">
                                  <span className="font-semibold text-slate-700 flex items-center gap-1">
                                    <span>{formatHotelDateShort(seg.check_in_date)}</span>
                                    <ArrowRight className="w-2.5 h-2.5 text-slate-400" />
                                    <span className="text-emerald-800 font-bold">
                                      {formatHotelDateShort(seg.check_out_date)}
                                    </span>
                                  </span>
                                  {seg.room_type_name && (
                                    <span className="truncate max-w-[120px] text-slate-500" title={seg.room_type_name}>
                                      {seg.room_type_name}
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="p-2.5 rounded-xl bg-teal-50/50 border border-teal-100 space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-teal-950 flex items-center gap-1.5">
                            <span>{formatHotelDateShort(b.check_in_date)}</span>
                            <ArrowRight className="w-3 h-3 text-teal-600" />
                            <span className="text-emerald-900">{formatHotelDateShort(b.check_out_date, true)}</span>
                          </span>
                          <span className="font-bold text-teal-800 bg-white px-2 py-0.5 rounded border border-teal-200 text-[11px]">
                            {totalNights} {totalNights === 1 ? 'Night' : 'Nights'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-slate-600">
                          <span className="flex items-center gap-1">
                            <BedDouble className="w-3.5 h-3.5 text-teal-700" />
                            <span className="font-medium text-slate-800">{b.room_type_name || 'Standard Room'}</span>
                          </span>
                          <span className="font-mono text-[10px] text-slate-400">
                            {b.check_in_date} → {b.check_out_date}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Section 3: Price & Payment Breakdown with Quick "+ Pay" Button */}
                  <div className="flex items-center justify-between text-[11px] bg-emerald-50/70 px-3 py-2 rounded-xl border border-emerald-200/70 text-emerald-950">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <DollarSign className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      {parsedPrice.total !== null ? (
                        <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                          {parsedPrice.steps.length > 1 ? (
                            <span
                              className="font-mono font-semibold text-emerald-800 truncate"
                              title={parsedPrice.cleanExpression || ''}
                            >
                              {parsedPrice.cleanExpression} =
                            </span>
                          ) : (
                            <span className="font-medium text-emerald-900">Paid:</span>
                          )}
                          <span className="font-extrabold text-emerald-950 bg-white px-2 py-0.2 rounded border border-emerald-200">
                            {parsedPrice.total.toLocaleString()}
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-500 italic">No payment recorded</span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenDetail(b, { quickPayment: true });
                      }}
                      title="Record an extension or hotel change payment (+)"
                      className="px-2 py-0.5 rounded-md bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-bold flex items-center gap-0.5 shrink-0 ml-2 transition cursor-pointer"
                    >
                      <Plus className="w-2.5 h-2.5" />
                      <span>Pay</span>
                    </button>
                  </div>

                  {/* Comment / Special Request Preview */}
                  {b.comment && (
                    <div className="p-2.5 bg-amber-50/80 border border-amber-200/80 rounded-xl text-xs text-amber-950 line-clamp-2 leading-relaxed flex items-start gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-amber-700 mt-0.5 shrink-0" />
                      <span className="italic">{b.comment}</span>
                    </div>
                  )}
                </div>

                {/* Card Footer: 1-Click Status Action (Check In / Check Out) & Open Details */}
                <div className="pt-3 mt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5">
                    {b.status === 'Confirmed' && (
                      <button
                        type="button"
                        disabled={updatingStatusId === b.id}
                        onClick={(e) => handleQuickStatusUpdate(e, b, 'Checked In')}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] flex items-center gap-1 shadow-2xs transition cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        <span>{updatingStatusId === b.id ? 'Updating...' : 'Check In'}</span>
                      </button>
                    )}
                    {b.status === 'Checked In' && (
                      <button
                        type="button"
                        disabled={updatingStatusId === b.id}
                        onClick={(e) => handleQuickStatusUpdate(e, b, 'Checked Out')}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-bold text-[11px] flex items-center gap-1 shadow-2xs transition cursor-pointer disabled:opacity-50"
                      >
                        <LogOut className="w-3 h-3" />
                        <span>{updatingStatusId === b.id ? 'Updating...' : 'Check Out'}</span>
                      </button>
                    )}
                    {(b.status === 'Checked Out' || b.status === 'Cancelled') && (
                      <span className="flex items-center gap-1 text-slate-400">
                        <Sparkles className="w-3.5 h-3.5 text-teal-600" />
                        <span>Synced with Calendar</span>
                      </span>
                    )}
                  </div>

                  <span className="text-teal-700 font-bold flex items-center gap-0.5 group-hover:translate-x-0.5 transition">
                    <span>Manage Card</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* TABLE / LIST VIEW */
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50/90 border-b border-slate-200 text-slate-500 uppercase tracking-wider font-bold text-[11px]">
                <tr>
                  <th className="py-3.5 px-4 whitespace-nowrap">
                    <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={isAllVisibleSelected}
                        onChange={handleToggleSelectAllVisible}
                        title="Select / Deselect all visible hotel bookings"
                        className="w-4 h-4 text-teal-600 rounded border-slate-300 focus:ring-teal-500 cursor-pointer"
                      />
                      <span>Hotel & Booking Ref</span>
                    </label>
                  </th>
                  <th className="py-3.5 px-4 whitespace-nowrap">Guest(s) in Room</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">Stay Schedule & Urgency</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">Payment / Total</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">Status</th>
                  <th className="py-3.5 px-4 text-right whitespace-nowrap">Quick Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredBookings.map((b) => {
                  const segments = getBookingStaySegments(b);
                  const guests = getBookingGuests(b);
                  const isMultiHotel = segments.length > 1;
                  const parsedPrice = parseHotelPriceInput(getBookingPriceString(b));
                  const totalNights = calculateStayNights(b.check_in_date, b.check_out_date);
                  const countdown = getCheckoutCountdownInfo(
                    b.check_in_date,
                    b.check_out_date,
                    todayStr,
                    b.status
                  );
                  const isSelected = selectedBookingIds.includes(b.id);
                  const statusDotClass =
                    b.status === 'Checked In'
                      ? 'bg-emerald-500'
                      : b.status === 'Confirmed'
                      ? 'bg-blue-500'
                      : b.status === 'Cancelled'
                      ? 'bg-rose-500'
                      : 'bg-slate-400';

                  return (
                    <tr
                      key={b.id}
                      onClick={() => handleOpenDetail(b)}
                      className={`group transition cursor-pointer ${
                        isSelected
                          ? 'bg-teal-50/70 hover:bg-teal-50'
                          : b.status === 'Checked Out' || b.status === 'Cancelled'
                          ? 'bg-slate-50/40 hover:bg-slate-100/60 opacity-85 hover:opacity-100'
                          : 'hover:bg-teal-50/40'
                      }`}
                    >
                      {/* Col 1: Hotel & Booking Ref */}
                      <td className="py-3.5 px-4 align-middle">
                        <div className="flex items-start gap-2.5 min-w-[190px]">
                          <div
                            onClick={(e) => handleToggleSelectBooking(b.id, e)}
                            className="flex items-center gap-2 shrink-0 mt-0.5"
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => {}}
                              title="Select booking"
                              className="w-4 h-4 text-teal-600 rounded border-slate-300 focus:ring-teal-500 cursor-pointer shrink-0"
                            />
                            <div className="w-8 h-8 rounded-xl bg-teal-50 border border-teal-200/70 text-teal-700 flex items-center justify-center shrink-0 group-hover:bg-teal-600 group-hover:text-white transition">
                              <Building2 className="w-4 h-4" />
                            </div>
                          </div>
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className="font-bold text-xs sm:text-sm text-slate-900 group-hover:text-teal-800 transition truncate max-w-[200px]"
                                title={b.hotel_name}
                              >
                                {b.hotel_name}
                              </span>
                              {isMultiHotel && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold shrink-0">
                                  <ArrowRightLeft className="w-2.5 h-2.5 text-indigo-600" />
                                  <span>{segments.length} Hotels</span>
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="inline-flex items-center font-mono text-[10px] font-bold text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200/80">
                                {b.booking_reference}
                              </span>
                              {b.hotel_city && (
                                <span className="inline-flex items-center gap-0.5 text-[11px] text-slate-500">
                                  <MapPin className="w-2.5 h-2.5 text-slate-400" />
                                  <span>{b.hotel_city}</span>
                                </span>
                              )}
                            </div>

                            {isMultiHotel && (
                              <div className="pt-1 space-y-1 border-t border-slate-100">
                                {segments.map((seg, idx) => (
                                  <div
                                    key={seg.id}
                                    className="text-[10px] text-slate-600 flex items-center gap-1.5 bg-indigo-50/50 px-2 py-0.5 rounded-md border border-indigo-100"
                                  >
                                    <span className="font-extrabold text-indigo-700">#{idx + 1}</span>
                                    <span className="font-semibold text-slate-800 truncate max-w-[130px]">
                                      {seg.hotel_name}
                                    </span>
                                    <span className="text-slate-400 shrink-0">
                                      ({formatHotelDateShort(seg.check_in_date)} → {formatHotelDateShort(seg.check_out_date)})
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {b.comment && (
                              <div
                                className="inline-flex items-center gap-1 text-[10px] text-amber-900 bg-amber-50 border border-amber-200/80 px-2 py-0.5 rounded-md max-w-[220px] truncate"
                                title={b.comment}
                              >
                                <FileText className="w-2.5 h-2.5 text-amber-600 shrink-0" />
                                <span className="italic truncate">{b.comment}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Col 2: Customers in Room */}
                      <td className="py-3.5 px-4 align-middle">
                        <div className="space-y-1.5 min-w-[180px]">
                          {guests.map((guest, idx) => (
                            <div
                              key={guest.client_id}
                              className="flex items-center gap-2.5 bg-slate-50/70 group-hover:bg-white px-2 py-1.5 rounded-xl border border-slate-200/60 transition"
                            >
                              <ClientAvatar
                                fullName={guest.client_name || 'Client'}
                                photoUrl={guest.client_photo_url}
                                size="sm"
                                allowPreview={true}
                                className="ring-1 ring-slate-200 shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenClient(guest.client_id);
                                    }}
                                    title="Open Client Profile"
                                    className="font-bold text-xs text-slate-900 hover:text-teal-700 hover:underline truncate text-left cursor-pointer"
                                  >
                                    {guest.client_name}
                                  </button>
                                  {guests.length > 1 && (
                                    <span
                                      className={`text-[9px] font-extrabold px-1.5 py-0.2 rounded shrink-0 ${
                                        idx === 0
                                          ? 'bg-teal-700 text-white'
                                          : 'bg-teal-50 text-teal-800 border border-teal-200'
                                      }`}
                                    >
                                      {idx === 0 ? 'Primary' : `#${idx + 1}`}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 font-mono truncate">
                                  {guest.passport_number || guest.client_code || 'No Passport'}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </td>

                      {/* Col 3: Stay Dates & Urgency */}
                      <td className="py-3.5 px-4 align-middle whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5 font-bold text-xs text-slate-900 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                          <Calendar className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                          <span>{formatHotelDateShort(b.check_in_date)}</span>
                          <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />
                          <span className="text-teal-900">{formatHotelDateShort(b.check_out_date, true)}</span>
                        </div>
                        <div className="flex items-center gap-1.5 mt-1.5">
                          <span className="inline-flex items-center text-[10px] font-bold text-teal-800 bg-teal-50 px-2 py-0.5 rounded-md border border-teal-200/80">
                            {totalNights} {totalNights === 1 ? 'Night' : 'Nights'}
                          </span>
                          <span
                            className={`inline-flex items-center text-[10px] font-bold px-2 py-0.5 rounded-md border ${getCountdownBadgeStyle(
                              countdown.tone
                            )}`}
                          >
                            {countdown.shortLabel}
                          </span>
                        </div>
                      </td>

                      {/* Col 4: Price / Payments */}
                      <td className="py-3.5 px-4 align-middle whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          {parsedPrice.total !== null ? (
                            <div>
                              <div className="inline-flex items-center gap-1 font-extrabold text-xs text-emerald-950 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200">
                                <DollarSign className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                <span>{parsedPrice.total.toLocaleString()}</span>
                              </div>
                              {parsedPrice.steps.length > 1 && (
                                <div
                                  className="text-[10px] font-mono font-semibold text-emerald-700 mt-1 max-w-[130px] truncate"
                                  title={parsedPrice.cleanExpression || ''}
                                >
                                  {parsedPrice.cleanExpression}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400 italic">No payment</span>
                          )}

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenDetail(b, { quickPayment: true });
                            }}
                            title="Record an extension or hotel change payment (+)"
                            className="px-2 py-1 rounded-lg bg-white hover:bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold inline-flex items-center gap-0.5 shadow-2xs transition cursor-pointer"
                          >
                            <Plus className="w-2.5 h-2.5" />
                            <span>Pay</span>
                          </button>
                        </div>
                      </td>

                      {/* Col 6: Status */}
                      <td className="py-3.5 px-4 align-middle whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full border whitespace-nowrap shadow-2xs ${getStatusBadge(
                            b.status
                          )}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} />
                          <span>{b.status}</span>
                        </span>
                      </td>

                      {/* Col 6: Quick Actions */}
                      <td className="py-3.5 px-4 align-middle text-right whitespace-nowrap">
                        <div className="inline-flex flex-col items-stretch justify-center gap-1 min-w-[96px]">
                          {b.status === 'Confirmed' && (
                            <button
                              type="button"
                              disabled={updatingStatusId === b.id}
                              onClick={(e) => handleQuickStatusUpdate(e, b, 'Checked In')}
                              className="w-full px-2.5 py-1 text-[11px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-2xs inline-flex items-center justify-center gap-1 transition cursor-pointer disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                              <span>{updatingStatusId === b.id ? '...' : 'Check In'}</span>
                            </button>
                          )}
                          {b.status === 'Checked In' && (
                            <button
                              type="button"
                              disabled={updatingStatusId === b.id}
                              onClick={(e) => handleQuickStatusUpdate(e, b, 'Checked Out')}
                              className="w-full px-2.5 py-1 text-[11px] font-bold text-white bg-slate-800 hover:bg-slate-900 rounded-lg shadow-2xs inline-flex items-center justify-center gap-1 transition cursor-pointer disabled:opacity-50"
                            >
                              <LogOut className="w-3 h-3 shrink-0" />
                              <span>{updatingStatusId === b.id ? '...' : 'Check Out'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenDetail(b, { addRoommate: true });
                            }}
                            title="Add another client to this room"
                            className="w-full px-2.5 py-1 text-[11px] font-bold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg inline-flex items-center justify-center gap-1 transition cursor-pointer"
                          >
                            <UserPlus className="w-3 h-3 text-teal-700 shrink-0" />
                            <span>+ Client</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenDetail(b, { changeHotel: true });
                            }}
                            title="Change / Add Hotel on Same Card"
                            className="w-full px-2.5 py-1 text-[11px] font-bold text-indigo-800 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg inline-flex items-center justify-center gap-1 transition cursor-pointer"
                          >
                            <ArrowRightLeft className="w-3 h-3 text-indigo-600 shrink-0" />
                            <span>+ Hotel</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenDetail(b);
                            }}
                            title="Open Full Booking Details"
                            className="w-full px-2.5 py-1 text-[11px] font-semibold text-slate-600 bg-slate-50 hover:bg-slate-100 hover:text-teal-700 border border-slate-200/80 rounded-lg inline-flex items-center justify-center gap-1 transition cursor-pointer"
                          >
                            <Eye className="w-3 h-3 shrink-0" />
                            <span>View</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modals */}
      <NewHotelBookingModal
        isOpen={newBookingModalOpen}
        onClose={() => setNewBookingModalOpen(false)}
        clients={clients}
        hotels={hotels}
        onBookingCreated={() => {
          fetchBookings(true);
          if (onRefreshData) onRefreshData();
        }}
        onOpenSettingsHotels={onOpenSettingsHotels}
      />

      <HotelBookingDetailModal
        isOpen={detailModalOpen}
        onClose={() => {
          setDetailModalOpen(false);
          setSelectedBooking(null);
          setOpenChangeHotelDirectly(false);
          setOpenAddRoommateDirectly(false);
          setOpenQuickPaymentDirectly(false);
        }}
        booking={selectedBooking}
        hotels={hotels}
        clients={clients}
        initialOpenChangeHotel={openChangeHotelDirectly}
        initialOpenAddRoommate={openAddRoommateDirectly}
        initialOpenQuickPayment={openQuickPaymentDirectly}
        onUpdated={() => {
          fetchBookings(true);
          if (onRefreshData) onRefreshData();
        }}
        onOpenClient={onOpenClient}
      />

      {/* Floating Batch Selection & Delete Bar */}
      {selectedBookingIds.length > 0 && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 bg-slate-900 text-white px-4 py-3 rounded-2xl border border-slate-700 shadow-2xl flex items-center justify-between gap-4 w-[calc(100%-2rem)] max-w-xl animate-in slide-in-from-bottom-3 duration-200">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="bg-teal-500/20 text-teal-300 border border-teal-400/30 text-xs font-bold px-2.5 py-1 rounded-full shrink-0">
              {selectedBookingIds.length} Selected
            </span>
            <span className="text-xs text-slate-300 truncate hidden sm:inline">
              Ready for batch deletion
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleToggleSelectAllVisible}
              className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold transition cursor-pointer"
            >
              {isAllVisibleSelected ? 'Deselect All' : `Select All (${filteredBookings.length})`}
            </button>
            <button
              type="button"
              onClick={() => setSelectedBookingIds([])}
              className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold transition cursor-pointer"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => setBatchDeleteModalOpen(true)}
              className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold shadow-xs inline-flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete ({selectedBookingIds.length})</span>
            </button>
          </div>
        </div>
      )}

      {/* Batch Delete Confirmation Modal */}
      {batchDeleteModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs animate-in fade-in duration-150"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !batchDeleting) setBatchDeleteModalOpen(false);
          }}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-6 space-y-4"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3.5">
              <div className="w-11 h-11 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Delete {selectedBookingIds.length} Selected Hotel Booking{selectedBookingIds.length === 1 ? '' : 's'}?
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  This will permanently remove the <strong>{selectedBookingIds.length}</strong> selected hotel booking{selectedBookingIds.length === 1 ? '' : 's'} and automatically clean up their linked check-out tasks from the Calendar.
                </p>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={batchDeleting}
                onClick={() => setBatchDeleteModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={batchDeleting}
                onClick={handleConfirmBatchDelete}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl shadow-xs inline-flex items-center gap-1.5 transition active:scale-95 cursor-pointer disabled:opacity-50"
              >
                {batchDeleting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>
                  {batchDeleting
                    ? 'Deleting...'
                    : `Yes, Delete ${selectedBookingIds.length} Booking${selectedBookingIds.length === 1 ? '' : 's'}`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
