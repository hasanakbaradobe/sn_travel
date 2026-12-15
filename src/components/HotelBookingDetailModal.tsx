import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  X,
  Building2,
  Calendar,
  BedDouble,
  Printer,
  Trash2,
  AlertCircle,
  MapPin,
  Edit2,
  FileText,
  Sparkles,
  Loader2,
  ExternalLink,
  Plus,
  DollarSign,
  Check,
  ArrowRightLeft,
  ArrowRight,
  Clock,
  Users,
  UserPlus,
} from 'lucide-react';
import { HotelBooking, HotelBookingStatus, Hotel, HotelRoom, HotelStaySegment, Client } from '../types';
import { ClientAvatar } from './ClientAvatar';
import { ClientSelectSearch } from './ClientSelectSearch';
import { api } from '../services/api';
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

interface HotelBookingDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  booking: HotelBooking | null;
  hotels?: Hotel[];
  clients?: Client[];
  initialOpenChangeHotel?: boolean;
  initialOpenAddRoommate?: boolean;
  initialOpenQuickPayment?: boolean;
  onUpdated: () => void;
  onOpenClient?: (clientId: number) => void;
}

function addDaysToDateStr(dateStr: string, days: number): string {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const HotelBookingDetailModal: React.FC<HotelBookingDetailModalProps> = ({
  isOpen,
  onClose,
  booking,
  hotels: propHotels,
  clients: propClients,
  initialOpenChangeHotel = false,
  initialOpenAddRoommate = false,
  initialOpenQuickPayment = false,
  onUpdated,
  onOpenClient,
}) => {
  const todayStr = getLocalDateString();

  const [availableHotels, setAvailableHotels] = useState<Hotel[]>(propHotels || []);
  const [availableClients, setAvailableClients] = useState<Client[]>(propClients || []);
  const [showAddRoommate, setShowAddRoommate] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [status, setStatus] = useState<HotelBookingStatus>(booking?.status || 'Confirmed');
  const [comment, setComment] = useState(booking?.comment || '');
  const [checkInDate, setCheckInDate] = useState(
    booking?.check_in_date ? String(booking.check_in_date).slice(0, 10) : ''
  );
  const [checkOutDate, setCheckOutDate] = useState(
    booking?.check_out_date ? String(booking.check_out_date).slice(0, 10) : ''
  );
  const [priceInput, setPriceInput] = useState<string>(getBookingPriceString(booking));
  const [quickAddAmount, setQuickAddAmount] = useState<string>('');
  const [showQuickAdd, setShowQuickAdd] = useState(false);

  // Change / Add Hotel on Same Card State
  const [showAddHotelPanel, setShowAddHotelPanel] = useState(false);
  const [newSegHotelId, setNewSegHotelId] = useState<number | null>(null);
  const [newSegRooms, setNewSegRooms] = useState<HotelRoom[]>([]);
  const [loadingNewSegRooms, setLoadingNewSegRooms] = useState(false);
  const [newSegRoomTypeId, setNewSegRoomTypeId] = useState<number | null>(null);
  const [newSegUseCustomRoom, setNewSegUseCustomRoom] = useState(false);
  const [newSegCustomRoomName, setNewSegCustomRoomName] = useState('');
  const [newSegCheckIn, setNewSegCheckIn] = useState('');
  const [newSegCheckOut, setNewSegCheckOut] = useState('');
  const [autoTrimPrevCheckout, setAutoTrimPrevCheckout] = useState(true);
  const [newSegPrice, setNewSegPrice] = useState('');
  const [appendNewSegPriceToTotal, setAppendNewSegPriceToTotal] = useState(true);
  const [newSegNote, setNewSegNote] = useState('');

  // Inline Edit Existing Segment State
  const [editingSegmentId, setEditingSegmentId] = useState<string | null>(null);
  const [editSegHotelId, setEditSegHotelId] = useState<number>(0);
  const [editSegRoomName, setEditSegRoomName] = useState<string>('');
  const [editSegCheckIn, setEditSegCheckIn] = useState<string>('');
  const [editSegCheckOut, setEditSegCheckOut] = useState<string>('');
  const [editSegPrice, setEditSegPrice] = useState<string>('');
  const [editSegNote, setEditSegNote] = useState<string>('');

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const priceInputRef = useRef<HTMLInputElement | null>(null);

  // Load partner hotels if not provided by parent
  useEffect(() => {
    if (propHotels && propHotels.length > 0) {
      setAvailableHotels(propHotels);
    } else if (isOpen) {
      api
        .getHotels(true)
        .then((list) => setAvailableHotels(list))
        .catch(() => {});
    }
  }, [propHotels, isOpen]);

  // Load all clients if not provided by parent
  useEffect(() => {
    if (propClients && propClients.length > 1) {
      setAvailableClients(propClients);
    } else if (isOpen) {
      api
        .getClients()
        .then((list) => setAvailableClients(list))
        .catch(() => {});
    }
  }, [propClients, isOpen]);

  const staySegments = useMemo(() => getBookingStaySegments(booking), [booking]);
  const bookingGuests = useMemo(() => getBookingGuests(booking), [booking]);
  const initializedSessionRef = useRef<string | null>(null);
  const isActivelyEditingRef = useRef(false);

  useEffect(() => {
    isActivelyEditingRef.current =
      isEditing ||
      Boolean(editingSegmentId) ||
      showAddHotelPanel ||
      showAddRoommate ||
      showQuickAdd;
  }, [isEditing, editingSegmentId, showAddHotelPanel, showAddRoommate, showQuickAdd]);

  // Initialize form state when modal opens or switches booking, without wiping unsaved edits on SSE refreshes
  useEffect(() => {
    if (!booking || !isOpen) {
      initializedSessionRef.current = null;
      return;
    }

    const sessionKey = `${booking.id}|${Boolean(initialOpenChangeHotel)}|${Boolean(initialOpenAddRoommate)}|${Boolean(initialOpenQuickPayment)}`;
    const isNewSession = initializedSessionRef.current !== sessionKey;

    if (isNewSession) {
      initializedSessionRef.current = sessionKey;
      setStatus(booking.status);
      setComment(booking.comment || '');
      setCheckInDate(booking.check_in_date ? String(booking.check_in_date).slice(0, 10) : '');
      setCheckOutDate(booking.check_out_date ? String(booking.check_out_date).slice(0, 10) : '');
      setPriceInput(getBookingPriceString(booking));
      setQuickAddAmount('');
      setShowQuickAdd(Boolean(initialOpenQuickPayment));
      setShowAddRoommate(Boolean(initialOpenAddRoommate));
      setIsEditing(false);
      setDeleteConfirm(false);
      setEditingSegmentId(null);
      setErrorMsg(null);

      // Prepare Change/Add Hotel defaults based on latest stay segment
      const segs = getBookingStaySegments(booking);
      const lastSeg = segs[segs.length - 1];
      const defaultStart = lastSeg?.check_out_date || todayStr;
      const defaultEnd = addDaysToDateStr(defaultStart, 3);
      setNewSegCheckIn(defaultStart);
      setNewSegCheckOut(defaultEnd);
      setAutoTrimPrevCheckout(true);
      setNewSegPrice('');
      setAppendNewSegPriceToTotal(true);
      setNewSegNote('');

      // Pick a different default hotel than the current one if multiple hotels exist
      const lastHotelId = lastSeg?.hotel_id || booking.hotel_id;
      const candidateHotels = propHotels && propHotels.length > 0 ? propHotels : availableHotels;
      const diffHotel = candidateHotels.find((h) => h.id !== lastHotelId) || candidateHotels[0];
      if (diffHotel) {
        setNewSegHotelId(diffHotel.id);
      }

      setShowAddHotelPanel(Boolean(initialOpenChangeHotel));
    } else if (!isActivelyEditingRef.current) {
      // Gently refresh read-only values when the user is not actively editing
      setStatus(booking.status);
      setComment(booking.comment || '');
      setCheckInDate(booking.check_in_date ? String(booking.check_in_date).slice(0, 10) : '');
      setCheckOutDate(booking.check_out_date ? String(booking.check_out_date).slice(0, 10) : '');
      setPriceInput(getBookingPriceString(booking));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking, isOpen, initialOpenChangeHotel, initialOpenAddRoommate, initialOpenQuickPayment]);

  // Ensure newSegHotelId is populated once availableHotels arrives
  useEffect(() => {
    if (!newSegHotelId && availableHotels.length > 0) {
      const lastHotelId = staySegments[staySegments.length - 1]?.hotel_id || booking?.hotel_id;
      const diffHotel = availableHotels.find((h) => h.id !== lastHotelId) || availableHotels[0];
      if (diffHotel) setNewSegHotelId(diffHotel.id);
    }
  }, [availableHotels, newSegHotelId, staySegments, booking]);

  // Load room types when newSegHotelId changes
  useEffect(() => {
    if (!newSegHotelId || !isOpen) {
      setNewSegRooms([]);
      return;
    }
    const foundHotel = availableHotels.find((h) => h.id === newSegHotelId);
    if (foundHotel?.rooms && foundHotel.rooms.length > 0) {
      setNewSegRooms(foundHotel.rooms);
      setNewSegRoomTypeId(foundHotel.rooms[0].id);
      setNewSegUseCustomRoom(false);
    } else {
      setLoadingNewSegRooms(true);
      api
        .getHotelRooms(newSegHotelId, true)
        .then((rooms) => {
          setNewSegRooms(rooms);
          if (rooms.length > 0) {
            setNewSegRoomTypeId(rooms[0].id);
            setNewSegUseCustomRoom(false);
          } else {
            setNewSegRoomTypeId(null);
            setNewSegUseCustomRoom(true);
          }
        })
        .catch(() => setNewSegRooms([]))
        .finally(() => setLoadingNewSegRooms(false));
    }
  }, [newSegHotelId, availableHotels, isOpen]);

  const newSegNights = useMemo(
    () => calculateStayNights(newSegCheckIn, newSegCheckOut),
    [newSegCheckIn, newSegCheckOut]
  );

  // Auto-calculate segment price if room has price_per_night
  useEffect(() => {
    if (!showAddHotelPanel || newSegUseCustomRoom || !newSegRoomTypeId) return;
    const room = newSegRooms.find((r) => r.id === newSegRoomTypeId);
    if (room?.price_per_night && newSegNights > 0) {
      setNewSegPrice(String(room.price_per_night * newSegNights * (booking?.room_count || 1)));
    }
  }, [showAddHotelPanel, newSegUseCustomRoom, newSegRoomTypeId, newSegRooms, newSegNights, booking?.room_count]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const nights = useMemo(() => calculateStayNights(checkInDate, checkOutDate), [checkInDate, checkOutDate]);

  if (!isOpen || !booking) return null;

  const parsedPrice = parseHotelPriceInput(priceInput);
  const lastStaySegment = staySegments[staySegments.length - 1];
  const isOverlappingPreviousStay =
    lastStaySegment &&
    newSegCheckIn &&
    newSegCheckIn < lastStaySegment.check_out_date &&
    newSegCheckIn >= lastStaySegment.check_in_date;

  const handleAppendPlusInEdit = () => {
    const trimmed = priceInput.trim();
    const nextVal = trimmed ? (trimmed.endsWith('+') ? `${trimmed} ` : `${trimmed} + `) : '';
    setPriceInput(nextVal);
    setTimeout(() => {
      if (priceInputRef.current) {
        priceInputRef.current.focus();
        const len = priceInputRef.current.value.length;
        priceInputRef.current.setSelectionRange(len, len);
      }
    }, 10);
  };

  const handleQuickAddPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const addClean = quickAddAmount.trim();
    if (!addClean) return;

    const currentStr = priceInput.trim();
    const combinedStr = currentStr ? `${currentStr} + ${addClean}` : addClean;
    const nextParsed = parseHotelPriceInput(combinedStr);

    try {
      setSaving(true);
      setErrorMsg(null);
      await api.updateHotelBooking(booking.id, {
        total_price: nextParsed.total,
        price_details: nextParsed.cleanExpression || combinedStr,
      });
      setPriceInput(nextParsed.cleanExpression || combinedStr);
      setQuickAddAmount('');
      setShowQuickAdd(false);
      onUpdated();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to add extension payment');
    } finally {
      setSaving(false);
    }
  };

  // Add a New Hotel Stay / Hotel Change on the Same Card
  const handleAddHotelSegment = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!newSegHotelId) {
      setErrorMsg('Please select the new hotel.');
      return;
    }
    if (!newSegCheckIn || !newSegCheckOut) {
      setErrorMsg('Please provide check-in and check-out dates for the new hotel.');
      return;
    }
    if (newSegCheckOut < newSegCheckIn) {
      setErrorMsg('New hotel check-out date cannot be earlier than its check-in date.');
      return;
    }

    const chosenHotel = availableHotels.find((h) => h.id === newSegHotelId);
    const chosenRoom = !newSegUseCustomRoom && newSegRoomTypeId
      ? newSegRooms.find((r) => r.id === newSegRoomTypeId)
      : null;
    const resolvedRoomName = newSegUseCustomRoom
      ? newSegCustomRoomName.trim() || 'Standard Room'
      : chosenRoom?.name || 'Standard Room';

    const updatedSegments: HotelStaySegment[] = staySegments.map((s) => ({ ...s }));

    // If client changed hotel early during the previous segment's date range and autoTrim is on,
    // trim the previous segment's check_out_date to the new hotel's check_in_date
    if (
      autoTrimPrevCheckout &&
      updatedSegments.length > 0 &&
      newSegCheckIn < updatedSegments[updatedSegments.length - 1].check_out_date &&
      newSegCheckIn >= updatedSegments[updatedSegments.length - 1].check_in_date
    ) {
      updatedSegments[updatedSegments.length - 1].check_out_date = newSegCheckIn;
    }

    const newSegment: HotelStaySegment = {
      id: `seg-${booking.id}-${Date.now()}`,
      hotel_id: newSegHotelId,
      hotel_name: chosenHotel?.name || 'Hotel',
      hotel_city: chosenHotel?.city || null,
      room_type_id: !newSegUseCustomRoom && newSegRoomTypeId ? newSegRoomTypeId : null,
      room_type_name: resolvedRoomName,
      check_in_date: newSegCheckIn,
      check_out_date: newSegCheckOut,
      price: newSegPrice.trim() || null,
      note: newSegNote.trim() || null,
    };

    updatedSegments.push(newSegment);
    updatedSegments.sort((a, b) => {
      const cmp = a.check_in_date.localeCompare(b.check_in_date);
      return cmp !== 0 ? cmp : a.check_out_date.localeCompare(b.check_out_date);
    });

    // Optionally append the new segment's price to total price history
    let nextPriceDetails = priceInput.trim();
    let nextTotalPrice = parsedPrice.total;
    if (appendNewSegPriceToTotal && newSegPrice.trim()) {
      const combined = nextPriceDetails ? `${nextPriceDetails} + ${newSegPrice.trim()}` : newSegPrice.trim();
      const parsedNext = parseHotelPriceInput(combined);
      nextPriceDetails = parsedNext.cleanExpression || combined;
      nextTotalPrice = parsedNext.total;
    }

    try {
      setSaving(true);
      await api.updateHotelBooking(booking.id, {
        stay_segments: updatedSegments,
        hotel_id: updatedSegments[updatedSegments.length - 1].hotel_id,
        room_type_id: updatedSegments[updatedSegments.length - 1].room_type_id || null,
        room_type_name: updatedSegments[updatedSegments.length - 1].room_type_name || null,
        check_in_date: updatedSegments[0].check_in_date,
        check_out_date: updatedSegments[updatedSegments.length - 1].check_out_date,
        total_price: nextTotalPrice,
        price_details: nextPriceDetails || null,
      });
      setPriceInput(nextPriceDetails);
      setShowAddHotelPanel(false);
      onUpdated();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to add hotel change to card');
    } finally {
      setSaving(false);
    }
  };

  const handleStartEditSegment = (seg: HotelStaySegment) => {
    setEditingSegmentId(seg.id);
    setEditSegHotelId(seg.hotel_id);
    setEditSegRoomName(seg.room_type_name || '');
    setEditSegCheckIn(seg.check_in_date);
    setEditSegCheckOut(seg.check_out_date);
    setEditSegPrice(seg.price || '');
    setEditSegNote(seg.note || '');
  };

  const handleSaveEditedSegment = async (segId: string) => {
    setErrorMsg(null);
    if (!editSegCheckIn || !editSegCheckOut) {
      setErrorMsg('Check-in and check-out dates are required for every hotel stay.');
      return;
    }
    if (editSegCheckOut < editSegCheckIn) {
      setErrorMsg('Check-out date cannot be earlier than check-in date.');
      return;
    }

    const chosenHotel = availableHotels.find((h) => h.id === editSegHotelId);
    const updatedSegments = staySegments
      .map((s) =>
        s.id === segId
          ? {
              ...s,
              hotel_id: editSegHotelId,
              hotel_name: chosenHotel?.name || s.hotel_name || 'Hotel',
              hotel_city: chosenHotel?.city ?? s.hotel_city ?? null,
              room_type_name: editSegRoomName.trim() || 'Standard Room',
              check_in_date: editSegCheckIn,
              check_out_date: editSegCheckOut,
              price: editSegPrice.trim() || null,
              note: editSegNote.trim() || null,
            }
          : s
      )
      .sort((a, b) => {
        const cmp = a.check_in_date.localeCompare(b.check_in_date);
        return cmp !== 0 ? cmp : a.check_out_date.localeCompare(b.check_out_date);
      });

    try {
      setSaving(true);
      await api.updateHotelBooking(booking.id, {
        stay_segments: updatedSegments,
        hotel_id: updatedSegments[updatedSegments.length - 1].hotel_id,
        room_type_name: updatedSegments[updatedSegments.length - 1].room_type_name || null,
        check_in_date: updatedSegments[0].check_in_date,
        check_out_date: updatedSegments[updatedSegments.length - 1].check_out_date,
      });
      setEditingSegmentId(null);
      onUpdated();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to update hotel stay segment');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSegment = async (segId: string) => {
    if (staySegments.length <= 1) return;
    const remaining = staySegments.filter((s) => s.id !== segId);
    try {
      setSaving(true);
      setErrorMsg(null);
      await api.updateHotelBooking(booking.id, {
        stay_segments: remaining,
        hotel_id: remaining[remaining.length - 1].hotel_id,
        room_type_id: remaining[remaining.length - 1].room_type_id || null,
        room_type_name: remaining[remaining.length - 1].room_type_name || null,
        check_in_date: remaining[0].check_in_date,
        check_out_date: remaining[remaining.length - 1].check_out_date,
      });
      onUpdated();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to remove hotel segment');
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (checkOutDate < checkInDate) {
      setErrorMsg('Check-out date cannot be earlier than check-in date');
      return;
    }

    const parsed = parseHotelPriceInput(priceInput);

    try {
      setSaving(true);
      await api.updateHotelBooking(booking.id, {
        status,
        comment: comment.trim() || null,
        check_in_date: checkInDate,
        check_out_date: checkOutDate,
        total_price: parsed.total,
        price_details: parsed.cleanExpression || (priceInput.trim() ? priceInput.trim() : null),
      });
      setPriceInput(parsed.cleanExpression || priceInput.trim());
      setIsEditing(false);
      onUpdated();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to update booking');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    try {
      setDeleting(true);
      await api.deleteHotelBooking(booking.id);
      onUpdated();
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to delete booking');
    } finally {
      setDeleting(false);
    }
  };

  const handleAddClientToRoom = async (cid: number | '') => {
    if (!cid || !booking) return;
    const numericId = Number(cid);
    const currentGuestIds = bookingGuests.map((g) => g.client_id);
    if (!numericId || currentGuestIds.includes(numericId)) return;

    const nextIds = [...currentGuestIds, numericId];
    const primaryClientId = nextIds[0];
    const additionalClientIds = nextIds.slice(1);

    try {
      setSaving(true);
      setErrorMsg(null);
      await api.updateHotelBooking(booking.id, {
        client_id: primaryClientId,
        additional_client_ids: additionalClientIds,
        guest_count: Math.max(booking.guest_count || 1, nextIds.length),
      });
      setShowAddRoommate(false);
      onUpdated();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to add client to room');
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveClientFromRoom = async (removeClientId: number) => {
    if (!booking) return;
    const currentGuestIds = bookingGuests.map((g) => g.client_id);
    if (currentGuestIds.length <= 1) {
      setErrorMsg('A hotel booking must have at least one client assigned.');
      return;
    }

    const nextIds = currentGuestIds.filter((id) => id !== removeClientId);
    const primaryClientId = nextIds[0];
    const additionalClientIds = nextIds.slice(1);

    try {
      setSaving(true);
      setErrorMsg(null);
      await api.updateHotelBooking(booking.id, {
        client_id: primaryClientId,
        additional_client_ids: additionalClientIds,
        guest_count: Math.max(1, nextIds.length),
      });
      onUpdated();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to remove client from room');
    } finally {
      setSaving(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const handleQuickStatusChange = async (newStatus: HotelBookingStatus) => {
    if (!booking || newStatus === booking.status || saving) return;
    try {
      setSaving(true);
      setErrorMsg(null);
      setStatus(newStatus);
      await api.updateHotelBooking(booking.id, { status: newStatus });
      onUpdated();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to update booking status');
    } finally {
      setSaving(false);
    }
  };

  const countdown = getCheckoutCountdownInfo(
    booking.check_in_date,
    booking.check_out_date,
    todayStr,
    booking.status
  );

  const getStatusBadge = (st: HotelBookingStatus) => {
    switch (st) {
      case 'Confirmed':
        return 'bg-blue-100 text-blue-800 border-blue-200';
      case 'Checked In':
        return 'bg-emerald-100 text-emerald-800 border-emerald-200';
      case 'Checked Out':
        return 'bg-slate-100 text-slate-700 border-slate-200';
      case 'Cancelled':
        return 'bg-rose-100 text-rose-800 border-rose-200';
      default:
        return 'bg-slate-100 text-slate-700 border-slate-200';
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/70 backdrop-blur-sm overflow-y-auto animate-in fade-in duration-200 cursor-pointer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden my-auto cursor-default"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-r from-teal-800 to-emerald-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center text-white border border-white/20 shrink-0">
              <Building2 className="w-5 h-5 text-teal-200" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold truncate">{booking.hotel_name}</h2>
                {bookingGuests.length > 1 && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-teal-500/30 text-teal-100 border border-teal-300/40 flex items-center gap-1">
                    <Users className="w-3 h-3" />
                    <span>{bookingGuests.length} Clients in Room</span>
                  </span>
                )}
                {staySegments.length > 1 && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/30 text-indigo-100 border border-indigo-300/40 flex items-center gap-1">
                    <ArrowRightLeft className="w-3 h-3" />
                    <span>{staySegments.length} Hotels on Card</span>
                  </span>
                )}
                <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${getStatusBadge(booking.status)}`}>
                  {booking.status}
                </span>
              </div>
              <p className="text-xs text-teal-200 font-mono">Reference: {booking.booking_reference}</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={handlePrint}
              title="Print voucher"
              className="p-1.5 rounded-lg text-teal-200 hover:text-white hover:bg-white/10 transition"
            >
              <Printer className="w-4 h-4" />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-teal-200 hover:text-white hover:bg-white/10 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="m-5 mb-0 p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {isEditing ? (
          /* Edit Form */
          <form onSubmit={handleSave} className="p-5 sm:p-6 space-y-4 overflow-y-auto flex-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  Initial Check-in Date
                </label>
                <input
                  type="date"
                  value={checkInDate}
                  onChange={(e) => setCheckInDate(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                  required
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Final Check-out Date
                  </label>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 5, 7].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => checkInDate && setCheckOutDate(addDaysToDateStr(checkInDate, n))}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition ${
                          nights === n
                            ? 'bg-teal-700 text-white border-teal-700'
                            : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-teal-50 hover:text-teal-800'
                        }`}
                      >
                        {n}N
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="date"
                  value={checkOutDate}
                  min={checkInDate}
                  onChange={(e) => setCheckOutDate(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 font-semibold text-emerald-900"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  Booking Status
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as any)}
                  className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 font-medium"
                >
                  <option value="Confirmed">Confirmed</option>
                  <option value="Checked In">Checked In</option>
                  <option value="Checked Out">Checked Out</option>
                  <option value="Cancelled">Cancelled</option>
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Price / Payments (Use + for Extensions)
                  </label>
                  <button
                    type="button"
                    onClick={handleAppendPlusInEdit}
                    className="px-2 py-0.5 text-[11px] font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg flex items-center gap-1 transition"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add +</span>
                  </button>
                </div>
                <input
                  ref={priceInputRef}
                  type="text"
                  value={priceInput}
                  onChange={(e) => setPriceInput(e.target.value)}
                  placeholder="e.g. 200 + 100 + 80"
                  className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
              </div>
            </div>

            {/* Live Payment Breakdown Preview in Edit Mode */}
            <div className="p-3.5 bg-teal-50/70 border border-teal-200/80 rounded-xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-teal-900 uppercase tracking-wider flex items-center gap-1.5">
                  <DollarSign className="w-3.5 h-3.5 text-teal-700" />
                  Payment Trace & Total Calculation
                </span>
                <span className="text-sm font-extrabold text-teal-900 bg-white px-2.5 py-0.5 rounded-lg border border-teal-200 shadow-2xs">
                  Total: {parsedPrice.total !== null ? parsedPrice.total.toLocaleString() : '0'}
                </span>
              </div>
              {parsedPrice.steps.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {parsedPrice.steps.map((step, idx) => (
                    <React.Fragment key={idx}>
                      {idx > 0 && <span className="text-xs font-bold text-teal-700">+</span>}
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-white text-slate-800 border border-teal-200 shadow-2xs">
                        <span className="text-[10px] font-semibold text-slate-400">#{idx + 1}:</span>
                        <span>{step.amount.toLocaleString()}</span>
                        {step.note && <span className="text-[10px] font-normal text-slate-500">({step.note})</span>}
                      </span>
                    </React.Fragment>
                  ))}
                  {parsedPrice.steps.length > 1 && (
                    <>
                      <span className="text-xs font-bold text-teal-700">=</span>
                      <span className="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-teal-700 text-white shadow-2xs">
                        {parsedPrice.total?.toLocaleString()}
                      </span>
                    </>
                  )}
                </div>
              ) : (
                <p className="text-xs text-teal-800/80">
                  Tip: Type <code className="font-mono font-bold bg-white px-1.5 py-0.5 rounded border border-teal-200">200 + 100 + 50</code> to record each payment when a client extends or changes hotel.
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Comment & Instructions
              </label>
              <textarea
                rows={3}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Leave a comment or special request note..."
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => {
                  setPriceInput(getBookingPriceString(booking));
                  setIsEditing(false);
                }}
                className="px-4 py-2 text-sm text-slate-600 hover:text-slate-800 rounded-xl"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-sm font-semibold flex items-center gap-2"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                Save Changes & Resync
              </button>
            </div>
          </form>
        ) : (
          /* View Details */
          <div className="p-5 sm:p-6 space-y-5 overflow-y-auto flex-1">
            {/* 1-Click Quick Status & Countdown Bar */}
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mr-1">
                  Quick Status:
                </span>
                {(['Confirmed', 'Checked In', 'Checked Out', 'Cancelled'] as HotelBookingStatus[]).map((st) => {
                  const isActive = booking.status === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      disabled={saving}
                      onClick={() => handleQuickStatusChange(st)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition cursor-pointer ${
                        isActive
                          ? st === 'Checked In'
                            ? 'bg-emerald-700 text-white border-emerald-700 shadow-2xs'
                            : st === 'Confirmed'
                            ? 'bg-blue-700 text-white border-blue-700 shadow-2xs'
                            : st === 'Checked Out'
                            ? 'bg-slate-800 text-white border-slate-800 shadow-2xs'
                            : 'bg-rose-700 text-white border-rose-700 shadow-2xs'
                          : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      {st}
                    </button>
                  );
                })}
              </div>

              <span
                className={`text-xs font-bold px-2.5 py-1 rounded-lg border flex items-center gap-1.5 ${
                  countdown.tone === 'overdue'
                    ? 'bg-rose-50 text-rose-800 border-rose-200'
                    : countdown.tone === 'today'
                    ? 'bg-amber-100 text-amber-950 border-amber-300'
                    : countdown.tone === 'tomorrow'
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : countdown.tone === 'done'
                    ? 'bg-slate-100 text-slate-600 border-slate-200'
                    : 'bg-teal-50 text-teal-800 border-teal-200'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                <span>{countdown.label}</span>
              </span>
            </div>

            {/* Multi-Client Room Guests Card */}
            <div className="p-4 bg-slate-50 border border-slate-200/90 rounded-2xl space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-teal-700" />
                    <span>
                      {bookingGuests.length > 1
                        ? `Customers Sharing This Room (${bookingGuests.length})`
                        : 'Customer in This Room'}
                    </span>
                  </span>
                  {bookingGuests.length > 1 && (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-100 text-teal-900 border border-teal-200">
                      Same Room
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setShowAddRoommate((prev) => !prev)}
                  className="px-3 py-1.5 text-xs bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-bold transition flex items-center gap-1.5 shadow-2xs cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>{showAddRoommate ? 'Close Picker' : '+ Add Client to Same Room'}</span>
                </button>
              </div>

              {showAddRoommate && (
                <div className="p-3 bg-white border border-teal-300 rounded-xl space-y-2 shadow-2xs">
                  <div className="text-[11px] font-bold text-teal-900">
                    Select another client to share this same room:
                  </div>
                  <ClientSelectSearch
                    clients={availableClients.filter(
                      (c) => !bookingGuests.some((g) => g.client_id === c.id)
                    )}
                    selectedClientId=""
                    onSelectClient={handleAddClientToRoom}
                    placeholder="Search client by name, passport number, or CL-ID..."
                  />
                </div>
              )}

              <div className="space-y-2">
                {bookingGuests.map((guest, idx) => (
                  <div
                    key={guest.client_id}
                    className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      idx === 0
                        ? 'bg-white border-teal-200 shadow-2xs'
                        : 'bg-white/80 border-slate-200'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <ClientAvatar
                        fullName={guest.client_name || 'Customer'}
                        photoUrl={guest.client_photo_url}
                        size="md"
                        className="ring-2 ring-teal-600/30 shadow-sm shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-bold text-slate-900 text-sm sm:text-base truncate">
                            {guest.client_name}
                          </h3>
                          {guest.client_code && (
                            <span className="text-[11px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded font-mono font-medium">
                              {guest.client_code}
                            </span>
                          )}
                          <span
                            className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                              idx === 0
                                ? 'bg-teal-50 text-teal-800 border border-teal-200'
                                : 'bg-slate-100 text-slate-700 border border-slate-200'
                            }`}
                          >
                            {idx === 0 ? 'Primary Guest' : `Roommate #${idx + 1}`}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">
                          Passport:{' '}
                          <span className="font-semibold text-slate-800 font-mono">
                            {guest.passport_number || 'N/A'}
                          </span>
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                      {onOpenClient && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenClient(guest.client_id);
                          }}
                          className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 text-slate-700 hover:text-teal-800 hover:border-teal-500 rounded-xl font-medium transition flex items-center gap-1 shadow-2xs"
                        >
                          <span>View Client</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                      {bookingGuests.length > 1 && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleRemoveClientFromRoom(guest.client_id)}
                          title="Remove this client from room"
                          className="px-2.5 py-1.5 text-xs bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl font-semibold transition flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Stay Information Summary Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 bg-teal-50/70 border border-teal-100 rounded-xl">
                <span className="text-[11px] font-semibold text-teal-800 uppercase tracking-wider block">
                  {staySegments.length > 1 ? 'First Check-in' : 'Check-in'}
                </span>
                <span className="text-sm font-bold text-teal-950 block mt-1">
                  {formatHotelDateShort(booking.check_in_date, true)}
                </span>
                <span className="text-[10px] text-teal-700/80 font-mono">{booking.check_in_date}</span>
              </div>

              <div className="p-3 bg-emerald-50/70 border border-emerald-100 rounded-xl">
                <span className="text-[11px] font-semibold text-emerald-800 uppercase tracking-wider block">
                  {staySegments.length > 1 ? 'Final Check-out' : 'Check-out'}
                </span>
                <span className="text-sm font-bold text-emerald-950 block mt-1">
                  {formatHotelDateShort(booking.check_out_date, true)}
                </span>
                <span className="text-[10px] text-emerald-700/80 font-mono">{booking.check_out_date}</span>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">Total Stay</span>
                <span className="text-sm font-bold text-slate-800 block mt-1">
                  {nights} {nights === 1 ? 'Night' : 'Nights'}
                </span>
                <span className="text-[10px] text-slate-500">{countdown.shortLabel}</span>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                  {staySegments.length > 1 ? 'Hotels Assigned' : 'Room Type'}
                </span>
                <span
                  className="text-sm font-bold text-slate-800 block mt-1 truncate"
                  title={staySegments.length > 1 ? `${staySegments.length} Hotels on Same Card` : booking.room_type_name || ''}
                >
                  {staySegments.length > 1 ? `${staySegments.length} Hotels` : booking.room_type_name || 'Standard'}
                </span>
                <span className="text-[10px] text-slate-500">
                  {bookingGuests.length} {bookingGuests.length === 1 ? 'Guest' : 'Guests in Room'}
                </span>
              </div>
            </div>

            {/* MULTI-HOTEL STAY & HOTEL CHANGE MANAGER (ON SAME CARD) */}
            <div className="p-4 bg-indigo-50/50 border border-indigo-200/80 rounded-2xl space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-indigo-950 uppercase tracking-wider flex items-center gap-1.5">
                    <ArrowRightLeft className="w-4 h-4 text-indigo-700" />
                    Assigned Hotels by Check-in & Check-out Date
                  </h4>
                  <p className="text-[11px] text-indigo-900/75 mt-0.5">
                    Assign different hotels by check-in and check-out dates on this same booking card when a client changes hotels.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setShowAddHotelPanel((prev) => !prev)}
                  className="px-3 py-1.5 bg-indigo-700 hover:bg-indigo-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition shadow-2xs cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{showAddHotelPanel ? 'Close Panel' : 'Change / Add Hotel'}</span>
                </button>
              </div>

              {/* Chronological List of Hotel Stays on this Card */}
              <div className="space-y-2.5">
                {staySegments.map((seg, idx) => {
                  const isLast = idx === staySegments.length - 1;
                  const segNights = calculateStayNights(seg.check_in_date, seg.check_out_date);
                  const timing = getSegmentTimingState(seg, todayStr, isLast);
                  const isEditingThisSeg = editingSegmentId === seg.id;

                  return (
                    <div
                      key={seg.id}
                      className={`p-3.5 rounded-xl border transition ${
                        timing === 'current'
                          ? 'bg-white border-teal-400 ring-1 ring-teal-400/40 shadow-2xs'
                          : timing === 'past'
                          ? 'bg-slate-50/90 border-slate-200 text-slate-600'
                          : 'bg-white border-indigo-200/90'
                      }`}
                    >
                      {isEditingThisSeg ? (
                        <div className="space-y-3">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-indigo-950">
                              Editing Stay #{idx + 1}
                            </span>
                            <button
                              type="button"
                              onClick={() => setEditingSegmentId(null)}
                              className="text-xs text-slate-500 hover:text-slate-700"
                            >
                              Cancel
                            </button>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Hotel</label>
                              <select
                                value={editSegHotelId}
                                onChange={(e) => setEditSegHotelId(Number(e.target.value))}
                                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-medium"
                              >
                                {availableHotels.map((h) => (
                                  <option key={h.id} value={h.id}>
                                    {h.name} {h.city ? `(${h.city})` : ''}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Room Type</label>
                              <input
                                type="text"
                                value={editSegRoomName}
                                onChange={(e) => setEditSegRoomName(e.target.value)}
                                placeholder="e.g. Deluxe Twin"
                                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Check-in</label>
                              <input
                                type="date"
                                value={editSegCheckIn}
                                onChange={(e) => setEditSegCheckIn(e.target.value)}
                                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-medium"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Check-out</label>
                              <input
                                type="date"
                                value={editSegCheckOut}
                                min={editSegCheckIn}
                                onChange={(e) => setEditSegCheckOut(e.target.value)}
                                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-medium"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Stay Note</label>
                              <input
                                type="text"
                                value={editSegNote}
                                onChange={(e) => setEditSegNote(e.target.value)}
                                placeholder="e.g. Changed hotel"
                                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
                              />
                            </div>
                          </div>

                          <div className="flex justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => setEditingSegmentId(null)}
                              className="px-3 py-1 text-xs text-slate-600 hover:bg-slate-100 rounded-lg"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => handleSaveEditedSegment(seg.id)}
                              className="px-3 py-1 bg-indigo-700 hover:bg-indigo-800 text-white rounded-lg text-xs font-bold flex items-center gap-1"
                            >
                              {saving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                              <span>Update Stay</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md ${
                                  timing === 'current'
                                    ? 'bg-teal-700 text-white'
                                    : timing === 'past'
                                    ? 'bg-slate-200 text-slate-700'
                                    : 'bg-indigo-100 text-indigo-800'
                                }`}
                              >
                                Stay #{idx + 1}
                              </span>
                              <span className="font-bold text-xs sm:text-sm text-slate-900 truncate">
                                {seg.hotel_name}
                              </span>
                              {seg.hotel_city && (
                                <span className="text-[11px] text-slate-500">({seg.hotel_city})</span>
                              )}
                              {timing === 'current' && (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300">
                                  Current Hotel
                                </span>
                              )}
                              {timing === 'past' && staySegments.length > 1 && (
                                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
                                  Previous Stay
                                </span>
                              )}
                              {timing === 'upcoming' && staySegments.length > 1 && (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 border border-sky-200">
                                  Next Hotel
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                              <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                                <Calendar className="w-3.5 h-3.5 text-teal-700" />
                                {seg.check_in_date}
                                <ArrowRight className="w-3 h-3 text-slate-400" />
                                <span className="text-emerald-800 font-bold">{seg.check_out_date}</span>
                              </span>
                              <span className="text-[11px] font-bold text-teal-800 bg-teal-50 px-1.5 py-0.5 rounded border border-teal-200">
                                {segNights} {segNights === 1 ? 'Night' : 'Nights'}
                              </span>
                              {seg.room_type_name && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-slate-600">
                                  <BedDouble className="w-3 h-3 text-slate-400" />
                                  {seg.room_type_name}
                                </span>
                              )}
                              {seg.price && (
                                <span className="text-[11px] font-bold text-emerald-800 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                                  Paid: {seg.price}
                                </span>
                              )}
                            </div>

                            {seg.note && (
                              <p className="text-[11px] text-indigo-900 bg-indigo-50/80 px-2 py-0.5 rounded inline-block">
                                Note: {seg.note}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 self-end sm:self-center shrink-0">
                            <button
                              type="button"
                              onClick={() => handleStartEditSegment(seg)}
                              title="Edit hotel or dates for this stay"
                              className="px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:text-indigo-800 bg-slate-100 hover:bg-indigo-50 rounded-lg transition flex items-center gap-1"
                            >
                              <Edit2 className="w-3 h-3" />
                              <span>Edit</span>
                            </button>
                            {staySegments.length > 1 && (
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => handleDeleteSegment(seg.id)}
                                title="Remove this hotel stay from card"
                                className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Add / Change Hotel Form on Same Card */}
              {showAddHotelPanel && (
                <form
                  onSubmit={handleAddHotelSegment}
                  className="p-4 bg-white border-2 border-indigo-300 rounded-xl space-y-3.5 shadow-sm animate-in fade-in duration-150"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                    <div className="flex items-center gap-2">
                      <span className="w-6 h-6 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-xs">
                        #{staySegments.length + 1}
                      </span>
                      <h5 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                        Assign New Hotel by Check-in & Check-out Date
                      </h5>
                    </div>

                    {/* Quick Date Presets */}
                    <div className="flex items-center gap-1.5">
                      {lastStaySegment && (
                        <button
                          type="button"
                          onClick={() => {
                            const start = lastStaySegment.check_out_date;
                            setNewSegCheckIn(start);
                            setNewSegCheckOut(addDaysToDateStr(start, 3));
                          }}
                          className="px-2 py-1 text-[10px] font-bold bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-800 rounded-lg border border-slate-200 transition"
                        >
                          After {lastStaySegment.check_out_date}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setNewSegCheckIn(todayStr);
                          setNewSegCheckOut(addDaysToDateStr(todayStr, 3));
                          setAutoTrimPrevCheckout(true);
                        }}
                        className="px-2 py-1 text-[10px] font-bold bg-amber-50 hover:bg-amber-100 text-amber-900 rounded-lg border border-amber-200 transition"
                      >
                        Switch Starting Today ({todayStr})
                      </button>
                    </div>
                  </div>

                  {/* Hotel & Room Selectors */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                        New Hotel <span className="text-rose-500">*</span>
                      </label>
                      <select
                        value={newSegHotelId || ''}
                        onChange={(e) => setNewSegHotelId(Number(e.target.value))}
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        required
                      >
                        {availableHotels.map((h) => (
                          <option key={h.id} value={h.id}>
                            {h.name} {h.city ? `(${h.city})` : ''} {h.star_rating ? `• ${h.star_rating}★` : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] font-bold text-slate-700 uppercase">Room Type</label>
                        <button
                          type="button"
                          onClick={() => setNewSegUseCustomRoom((prev) => !prev)}
                          className="text-[10px] text-indigo-700 hover:underline font-semibold"
                        >
                          {newSegUseCustomRoom ? 'Select from list' : 'Custom room'}
                        </button>
                      </div>
                      {newSegUseCustomRoom ? (
                        <input
                          type="text"
                          value={newSegCustomRoomName}
                          onChange={(e) => setNewSegCustomRoomName(e.target.value)}
                          placeholder="e.g. Superior Double, Twin Room"
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      ) : (
                        <select
                          value={newSegRoomTypeId || ''}
                          onChange={(e) => setNewSegRoomTypeId(Number(e.target.value))}
                          disabled={loadingNewSegRooms || newSegRooms.length === 0}
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100"
                        >
                          {newSegRooms.length === 0 ? (
                            <option value="">Standard Room</option>
                          ) : (
                            newSegRooms.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name} {r.price_per_night ? `— $${r.price_per_night}/night` : ''}
                              </option>
                            ))
                          )}
                        </select>
                      )}
                    </div>
                  </div>

                  {/* Check-in & Check-out Dates for the New Hotel */}
                  <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-slate-700 uppercase">
                        Select Stay Dates or Quick Duration:
                      </span>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 5, 7].map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => newSegCheckIn && setNewSegCheckOut(addDaysToDateStr(newSegCheckIn, n))}
                            className={`px-2 py-0.5 rounded text-[10px] font-bold border transition cursor-pointer ${
                              newSegNights === n
                                ? 'bg-indigo-700 text-white border-indigo-700'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-indigo-50 hover:text-indigo-800'
                            }`}
                          >
                            +{n} {n === 1 ? 'Night' : 'Nights'}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                          New Hotel Check-in <span className="text-rose-500">*</span>
                        </label>
                        <input
                          type="date"
                          value={newSegCheckIn}
                          onChange={(e) => setNewSegCheckIn(e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-semibold"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                          New Hotel Check-out <span className="text-rose-500">*</span>
                        </label>
                        <input
                          type="date"
                          value={newSegCheckOut}
                          min={newSegCheckIn}
                          onChange={(e) => setNewSegCheckOut(e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-semibold text-emerald-900"
                          required
                        />
                      </div>
                      <div className="flex flex-col justify-end">
                        <div className="px-3 py-1.5 bg-white rounded-lg border border-slate-200 flex items-center justify-between">
                          <span className="text-[11px] text-slate-500 flex items-center gap-1">
                            <Clock className="w-3 h-3 text-slate-400" />
                            Stay:
                          </span>
                          <span className="text-xs font-bold text-indigo-800">
                            {newSegNights} {newSegNights === 1 ? 'Night' : 'Nights'}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Smart overlap detection when client switches hotel before previous checkout date */}
                  {isOverlappingPreviousStay && lastStaySegment && (
                    <label className="flex items-start gap-2 p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-950 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoTrimPrevCheckout}
                        onChange={(e) => setAutoTrimPrevCheckout(e.target.checked)}
                        className="mt-0.5 rounded border-amber-400 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>
                        <strong>Early Hotel Change Detected:</strong> Automatically update previous stay at{' '}
                        <strong>{lastStaySegment.hotel_name}</strong> check-out date from{' '}
                        <span className="underline">{lastStaySegment.check_out_date}</span> to{' '}
                        <strong className="text-indigo-900">{newSegCheckIn}</strong>.
                      </span>
                    </label>
                  )}

                  {/* Price & Note for this hotel segment */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                        Payment / Price for This Hotel (Optional)
                      </label>
                      <input
                        type="text"
                        value={newSegPrice}
                        onChange={(e) => setNewSegPrice(e.target.value)}
                        placeholder="e.g. 180"
                        className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-semibold"
                      />
                      {newSegPrice.trim() && (
                        <label className="flex items-center gap-1.5 mt-1.5 text-[11px] text-slate-600 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={appendNewSegPriceToTotal}
                            onChange={(e) => setAppendNewSegPriceToTotal(e.target.checked)}
                            className="rounded border-slate-300 text-indigo-600"
                          />
                          <span>Add (+ {newSegPrice.trim()}) to card total payment history</span>
                        </label>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                        Reason / Change Note (Optional)
                      </label>
                      <input
                        type="text"
                        value={newSegNote}
                        onChange={(e) => setNewSegNote(e.target.value)}
                        placeholder="e.g. Client changed hotel to Bukit Bintang"
                        className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => setShowAddHotelPanel(false)}
                      className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-lg font-medium"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-4 py-1.5 bg-indigo-700 hover:bg-indigo-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-2xs transition cursor-pointer"
                    >
                      {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      <span>Save Hotel to Same Card</span>
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Price & Payment History (Stay Extensions) Card */}
            <div className="p-4 bg-emerald-50/60 border border-emerald-200/80 rounded-2xl space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-emerald-950 uppercase tracking-wider flex items-center gap-1.5">
                    <DollarSign className="w-4 h-4 text-emerald-700" />
                    Hotel Price & Payment History
                  </h4>
                  <p className="text-[11px] text-emerald-800/80 mt-0.5">
                    Track initial payment, hotel changes, and each stay extension with <strong className="font-mono">+</strong>
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {parsedPrice.total !== null && (
                    <span className="px-3 py-1 bg-white border border-emerald-300 rounded-xl text-sm font-extrabold text-emerald-900 shadow-2xs">
                      Total: {parsedPrice.total.toLocaleString()}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowQuickAdd((prev) => !prev)}
                    className="px-2.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-semibold flex items-center gap-1 transition shadow-2xs"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add + Payment</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditing(true)}
                    className="px-2.5 py-1.5 bg-white hover:bg-emerald-100/70 text-emerald-900 border border-emerald-300 rounded-xl text-xs font-semibold flex items-center gap-1 transition"
                  >
                    <Edit2 className="w-3 h-3" />
                    <span>Edit Price</span>
                  </button>
                </div>
              </div>

              {parsedPrice.steps.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {parsedPrice.steps.map((step, idx) => (
                    <React.Fragment key={idx}>
                      {idx > 0 && <span className="text-xs font-bold text-emerald-700">+</span>}
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-white text-slate-900 border border-emerald-200 shadow-2xs">
                        <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded">
                          {idx === 0 ? 'Initial' : `Pay #${idx + 1}`}
                        </span>
                        <span>{step.amount.toLocaleString()}</span>
                        {step.note && <span className="text-[10px] font-normal text-slate-500">({step.note})</span>}
                      </span>
                    </React.Fragment>
                  ))}
                  {parsedPrice.steps.length > 1 && (
                    <>
                      <span className="text-xs font-bold text-emerald-700">=</span>
                      <span className="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-emerald-700 text-white shadow-2xs">
                        {parsedPrice.total?.toLocaleString()}
                      </span>
                    </>
                  )}
                </div>
              ) : (
                <div className="text-xs text-slate-500 italic bg-white/80 px-3 py-2 rounded-xl border border-emerald-100">
                  No price recorded yet. Click <strong>&ldquo;+ Add Payment&rdquo;</strong> or <strong>&ldquo;Edit Price&rdquo;</strong> to enter price (e.g. <code className="font-mono font-semibold">200 + 100</code>).
                </div>
              )}

              {showQuickAdd && (
                <form onSubmit={handleQuickAddPayment} className="pt-2 border-t border-emerald-200/70 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <div className="flex items-center gap-1.5 flex-1 bg-white px-3 py-1.5 rounded-xl border border-emerald-300 focus-within:ring-2 focus-within:ring-emerald-500">
                    {priceInput.trim() && (
                      <span className="text-xs font-mono font-bold text-slate-500 shrink-0">
                        {priceInput.trim()} +
                      </span>
                    )}
                    <input
                      type="text"
                      value={quickAddAmount}
                      onChange={(e) => setQuickAddAmount(e.target.value)}
                      placeholder="Enter extension payment (e.g. 100 or 100 + 50)"
                      className="w-full text-xs font-semibold text-slate-900 focus:outline-none"
                      autoFocus
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="submit"
                      disabled={saving || !quickAddAmount.trim()}
                      className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-xl text-xs font-semibold flex items-center gap-1 transition"
                    >
                      {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      <span>Save Payment</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowQuickAdd(false);
                        setQuickAddAmount('');
                      }}
                      className="px-2.5 py-1.5 text-xs text-slate-600 hover:text-slate-800 rounded-xl"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Hotel Address / City */}
            {(booking.hotel_city || booking.hotel_address) && (
              <div className="text-xs text-slate-600 flex items-start gap-1.5 px-1">
                <MapPin className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                <span>
                  {booking.hotel_address ? `${booking.hotel_address}, ` : ''}
                  {booking.hotel_city}
                </span>
              </div>
            )}

            {/* Comment Section */}
            {booking.comment && (
              <div className="p-4 bg-amber-50/70 border border-amber-200/80 rounded-xl">
                <h4 className="text-xs font-bold text-amber-900 uppercase tracking-wider flex items-center gap-1.5 mb-1.5">
                  <FileText className="w-3.5 h-3.5 text-amber-700" />
                  Staff Comment & Notes
                </h4>
                <p className="text-sm text-amber-950 leading-relaxed whitespace-pre-line">{booking.comment}</p>
              </div>
            )}

            {/* Calendar & Tasks Synchronization Status */}
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between text-xs text-slate-600">
              <span className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-teal-600 shrink-0" />
                <span>
                  Final check-out is synced with <strong>Calendar</strong> & <strong>Tasks</strong> for{' '}
                  <span className="font-semibold text-teal-800">{booking.check_out_date}</span>
                </span>
              </span>
              <span className="text-[11px] bg-teal-100 text-teal-800 font-semibold px-2 py-0.5 rounded-full">
                Auto-Scheduled
              </span>
            </div>

            {/* Bottom Actions */}
            <div className="flex items-center justify-between pt-4 border-t border-slate-200">
              {deleteConfirm ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-rose-600 font-medium">Delete booking?</span>
                  <button
                    onClick={handleDelete}
                    disabled={deleting}
                    className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold"
                  >
                    {deleting ? 'Deleting...' : 'Yes, Delete'}
                  </button>
                  <button
                    onClick={() => setDeleteConfirm(false)}
                    className="px-2 py-1.5 text-slate-500 hover:text-slate-700 text-xs"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setDeleteConfirm(true)}
                  className="text-xs text-rose-600 hover:text-rose-800 flex items-center gap-1.5 font-medium px-2 py-1 rounded-lg hover:bg-rose-50 transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Booking</span>
                </button>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsEditing(true)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>Edit Status / Price / Notes</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-semibold transition"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
