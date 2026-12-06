import React, { useState, useEffect } from 'react';
import {
  X,
  Building2,
  Calendar,
  User,
  Users,
  BedDouble,
  FileText,
  Clock,
  Sparkles,
  AlertCircle,
  Loader2,
  CheckCircle2,
  Plus,
  ArrowRightLeft,
  Trash2,
} from 'lucide-react';
import { Client, Hotel, HotelRoom, HotelStaySegment } from '../types';
import { api } from '../services/api';
import { ClientSelectSearch } from './ClientSelectSearch';
import { ClientAvatar } from './ClientAvatar';
import { parseHotelPriceInput, calculateStayNights } from '../utils/hotelPrice';
import { getLocalDateString, addDaysLocal } from '../utils/date';

interface NewHotelBookingModalProps {
  isOpen: boolean;
  onClose: () => void;
  clientId?: number;
  clientName?: string;
  clients: Client[];
  hotels: Hotel[];
  onBookingCreated: () => void;
  onOpenSettingsHotels?: () => void;
}

interface ExtraStayDraft {
  id: string;
  hotel_id: number;
  room_type_name: string;
  check_in_date: string;
  check_out_date: string;
  note: string;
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

export const NewHotelBookingModal: React.FC<NewHotelBookingModalProps> = ({
  isOpen,
  onClose,
  clientId,
  clientName,
  clients: propClients,
  hotels,
  onBookingCreated,
  onOpenSettingsHotels,
}) => {
  const todayStr = getLocalDateString();
  const defaultCheckoutStr = addDaysLocal(3);

  const [allClients, setAllClients] = useState<Client[]>(propClients || []);
  const [selectedClientIds, setSelectedClientIds] = useState<number[]>(clientId ? [clientId] : []);
  const [selectedHotelId, setSelectedHotelId] = useState<number | null>(hotels[0]?.id || null);
  const [selectedRoomTypeId, setSelectedRoomTypeId] = useState<number | null>(null);
  const [customRoomName, setCustomRoomName] = useState('');
  const [useCustomRoom, setUseCustomRoom] = useState(false);
  const [checkInDate, setCheckInDate] = useState(todayStr);
  const [checkOutDate, setCheckOutDate] = useState(defaultCheckoutStr);
  const [extraStays, setExtraStays] = useState<ExtraStayDraft[]>([]);

  const [guestCount, setGuestCount] = useState(1);
  const [roomCount, setRoomCount] = useState(1);
  const [status, setStatus] = useState<'Confirmed' | 'Checked In' | 'Checked Out' | 'Cancelled'>('Confirmed');
  const [totalPrice, setTotalPrice] = useState<string>('');
  const [currency, setCurrency] = useState('USD');
  const [comment, setComment] = useState('');
  const [specialRequests, setSpecialRequests] = useState('');

  const [hotelRooms, setHotelRooms] = useState<HotelRoom[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Ensure full client list is available even if opened from a single-client profile
  useEffect(() => {
    if (propClients && propClients.length > 1) {
      setAllClients(propClients);
    } else if (isOpen) {
      api
        .getClients()
        .then((list) => setAllClients(list))
        .catch(() => {
          if (propClients) setAllClients(propClients);
        });
    }
  }, [propClients, isOpen]);

  // Escape key listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Sync incoming props and reset on open
  useEffect(() => {
    if (isOpen) {
      setSelectedClientIds(clientId ? [clientId] : []);
      setGuestCount(1);
      if (hotels.length > 0 && !selectedHotelId) {
        setSelectedHotelId(hotels[0].id);
      }
      setCheckInDate(todayStr);
      setCheckOutDate(defaultCheckoutStr);
      setExtraStays([]);
      setComment('');
      setSpecialRequests('');
      setTotalPrice('');
      setErrorMsg(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, clientId]);

  const handleAddRoomClient = (cid: number | '') => {
    if (!cid) return;
    const numericId = Number(cid);
    if (!numericId || selectedClientIds.includes(numericId)) return;
    const nextIds = [...selectedClientIds, numericId];
    setSelectedClientIds(nextIds);
    setGuestCount((prev) => Math.max(prev, nextIds.length));
  };

  const handleRemoveRoomClient = (cid: number) => {
    const nextIds = selectedClientIds.filter((id) => id !== cid);
    setSelectedClientIds(nextIds);
  };

  // Load room types whenever hotel changes
  useEffect(() => {
    if (!selectedHotelId) {
      setHotelRooms([]);
      return;
    }
    const currentHotel = hotels.find((h) => h.id === selectedHotelId);
    if (currentHotel?.rooms && currentHotel.rooms.length > 0) {
      setHotelRooms(currentHotel.rooms);
      setSelectedRoomTypeId(currentHotel.rooms[0].id);
      if (currentHotel.rooms[0].price_per_night) {
        setTotalPrice(String(currentHotel.rooms[0].price_per_night * 3));
      }
    } else {
      setLoadingRooms(true);
      api
        .getHotelRooms(selectedHotelId, true)
        .then((rooms) => {
          setHotelRooms(rooms);
          if (rooms.length > 0) {
            setSelectedRoomTypeId(rooms[0].id);
            if (rooms[0].price_per_night) {
              setTotalPrice(String(rooms[0].price_per_night * 3));
            }
          } else {
            setSelectedRoomTypeId(null);
            setUseCustomRoom(true);
          }
        })
        .catch((err) => {
          console.error(err);
          setHotelRooms([]);
        })
        .finally(() => setLoadingRooms(false));
    }
  }, [selectedHotelId, hotels]);

  // Calculate nights for primary stay
  const nights = React.useMemo(() => calculateStayNights(checkInDate, checkOutDate), [checkInDate, checkOutDate]);

  // Auto-update price when room type, nights, or roomCount change
  useEffect(() => {
    if (!isOpen || useCustomRoom || !selectedRoomTypeId) return;
    const room = hotelRooms.find((r) => r.id === selectedRoomTypeId);
    if (room?.price_per_night && nights > 0) {
      setTotalPrice(String(room.price_per_night * nights * roomCount));
    }
  }, [isOpen, useCustomRoom, selectedRoomTypeId, hotelRooms, nights, roomCount]);

  const handleRoomSelect = (roomId: number) => {
    setSelectedRoomTypeId(roomId);
    setUseCustomRoom(false);
    const room = hotelRooms.find((r) => r.id === roomId);
    if (room?.price_per_night && nights > 0) {
      setTotalPrice(String(room.price_per_night * nights * roomCount));
    }
  };

  const handleAddExtraStay = () => {
    const prevCheckout =
      extraStays.length > 0 ? extraStays[extraStays.length - 1].check_out_date : checkOutDate || todayStr;
    const prevHotelId =
      extraStays.length > 0 ? extraStays[extraStays.length - 1].hotel_id : selectedHotelId || hotels[0]?.id || 0;
    const nextHotel = hotels.find((h) => h.id !== prevHotelId) || hotels[0];
    setExtraStays((prev) => [
      ...prev,
      {
        id: `draft-${Date.now()}-${prev.length + 2}`,
        hotel_id: nextHotel ? nextHotel.id : prevHotelId,
        room_type_name: 'Standard Room',
        check_in_date: prevCheckout,
        check_out_date: addDaysToDateStr(prevCheckout, 3),
        note: '',
      },
    ]);
  };

  const handleUpdateExtraStay = (id: string, patch: Partial<ExtraStayDraft>) => {
    setExtraStays((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const handleRemoveExtraStay = (id: string) => {
    setExtraStays((prev) => prev.filter((s) => s.id !== id));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (selectedClientIds.length === 0) {
      setErrorMsg('Please select at least one customer.');
      return;
    }
    if (!selectedHotelId) {
      setErrorMsg('Please select a hotel partner.');
      return;
    }
    if (!checkInDate || !checkOutDate) {
      setErrorMsg('Both check-in and check-out dates are required.');
      return;
    }
    if (checkOutDate < checkInDate) {
      setErrorMsg('Check-out date must be on or after check-in date.');
      return;
    }

    for (let i = 0; i < extraStays.length; i++) {
      const ex = extraStays[i];
      if (!ex.hotel_id || !ex.check_in_date || !ex.check_out_date) {
        setErrorMsg(`Please select a hotel and valid dates for Stay #${i + 2}.`);
        return;
      }
      if (ex.check_out_date < ex.check_in_date) {
        setErrorMsg(`Check-out date must be on or after check-in date for Stay #${i + 2}.`);
        return;
      }
    }

    let roomTypeName: string | undefined = undefined;
    let roomTypeId: number | null = null;

    if (useCustomRoom || !selectedRoomTypeId) {
      roomTypeName = customRoomName.trim() || 'Standard Room';
    } else {
      roomTypeId = selectedRoomTypeId;
      const room = hotelRooms.find((r) => r.id === selectedRoomTypeId);
      roomTypeName = room ? room.name : undefined;
    }

    const firstHotel = hotels.find((h) => h.id === selectedHotelId);
    const segments: HotelStaySegment[] = [
      {
        id: `seg-init-1`,
        hotel_id: selectedHotelId,
        hotel_name: firstHotel?.name || 'Hotel',
        hotel_city: firstHotel?.city || null,
        room_type_id: roomTypeId,
        room_type_name: roomTypeName || 'Standard Room',
        check_in_date: checkInDate,
        check_out_date: checkOutDate,
        price: null,
        note: null,
      },
      ...extraStays.map((ex, idx) => {
        const h = hotels.find((item) => item.id === ex.hotel_id);
        return {
          id: `seg-init-${idx + 2}`,
          hotel_id: ex.hotel_id,
          hotel_name: h?.name || 'Hotel',
          hotel_city: h?.city || null,
          room_type_id: null,
          room_type_name: ex.room_type_name.trim() || 'Standard Room',
          check_in_date: ex.check_in_date,
          check_out_date: ex.check_out_date,
          price: null,
          note: ex.note.trim() || null,
        };
      }),
    ].sort((a, b) => {
      const cmp = a.check_in_date.localeCompare(b.check_in_date);
      return cmp !== 0 ? cmp : a.check_out_date.localeCompare(b.check_out_date);
    });

    const latestSeg = segments[segments.length - 1];
    const parsedPrice = parseHotelPriceInput(totalPrice);
    const primaryClientId = selectedClientIds[0];
    const additionalClientIds = selectedClientIds.slice(1);

    try {
      setSubmitting(true);
      await api.createHotelBooking({
        client_id: primaryClientId,
        additional_client_ids: additionalClientIds,
        hotel_id: latestSeg.hotel_id,
        room_type_id: latestSeg.room_type_id || null,
        room_type_name: latestSeg.room_type_name || undefined,
        check_in_date: segments[0].check_in_date,
        check_out_date: latestSeg.check_out_date,
        stay_segments: segments,
        guest_count: Math.max(guestCount, selectedClientIds.length),
        room_count: roomCount,
        status,
        comment: comment.trim() || null,
        special_requests: specialRequests.trim() || null,
        total_price: parsedPrice.total,
        price_details: parsedPrice.cleanExpression || (totalPrice.trim() ? totalPrice.trim() : null),
        currency,
      });

      onBookingCreated();
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to assign hotel to customer');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const selectedClients = selectedClientIds
    .map((id) => allClients.find((c) => c.id === id))
    .filter((c): c is Client => Boolean(c));

  const availableClientsToAdd = allClients.filter((c) => !selectedClientIds.includes(c.id));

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
        <div className="bg-gradient-to-r from-teal-700 via-teal-800 to-emerald-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center text-white backdrop-blur-sm border border-white/20">
              <Building2 className="w-5 h-5 text-teal-200" />
            </div>
            <div>
              <h2 className="text-lg font-bold">Assign Hotel to Customer</h2>
              <p className="text-xs text-teal-200">
                {clientName ? `Booking for: ${clientName}` : 'Assign one or multiple clients to the same hotel room'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-teal-200 hover:text-white hover:bg-white/10 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-5 overflow-y-auto flex-1">
          {errorMsg && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Automation Notification Banner */}
          <div className="p-3.5 bg-gradient-to-r from-teal-50 to-emerald-50 border border-teal-200/80 rounded-xl flex items-start gap-3">
            <Sparkles className="w-4 h-4 text-teal-700 mt-0.5 shrink-0" />
            <div className="text-xs text-teal-900 leading-relaxed">
              <span className="font-semibold text-teal-950">Automated Calendar & Task Integration:</span> The final check-out
              date will be automatically scheduled on the Agency Calendar and a high-priority checkout task will be
              created for all clients assigned to this room.
            </div>
          </div>

          {/* Multi-Client Same Room Selection */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                {selectedClientIds.length > 1 ? (
                  <Users className="w-3.5 h-3.5 text-teal-700" />
                ) : (
                  <User className="w-3.5 h-3.5 text-teal-700" />
                )}
                <span>
                  Customers in This Room ({selectedClientIds.length}){' '}
                  <span className="text-rose-500">*</span>
                </span>
              </label>
              {selectedClientIds.length > 1 && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-50 text-teal-800 border border-teal-200">
                  Sharing Same Room ({selectedClientIds.length} Clients)
                </span>
              )}
            </div>

            {/* Selected Room Clients List */}
            {selectedClients.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {selectedClients.map((c, idx) => (
                  <div
                    key={c.id}
                    className={`p-2.5 rounded-xl border flex items-center justify-between gap-2.5 ${
                      idx === 0
                        ? 'bg-teal-50/60 border-teal-300'
                        : 'bg-slate-50 border-slate-200'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ClientAvatar
                        fullName={c.full_name}
                        photoUrl={c.photo_url}
                        size="sm"
                        className="ring-1 ring-slate-300 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-slate-900 truncate">{c.full_name}</span>
                          <span
                            className={`text-[9px] font-extrabold px-1.5 py-0.2 rounded shrink-0 ${
                              idx === 0
                                ? 'bg-teal-700 text-white'
                                : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {idx === 0 ? 'Primary' : `Guest #${idx + 1}`}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono truncate">
                          {c.passport_number} • {c.client_id}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleRemoveRoomClient(c.id)}
                      title="Remove client from room"
                      className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Search & Add Client to Same Room */}
            <ClientSelectSearch
              clients={availableClientsToAdd}
              selectedClientId=""
              onSelectClient={handleAddRoomClient}
              placeholder={
                selectedClientIds.length === 0
                  ? 'Search customer by name, passport number, or CL-ID...'
                  : '+ Add another client to share this same room (search by name, passport, or CL-ID)...'
              }
            />
          </div>

          {/* Hotel Selection (Stay #1) */}
          <div className="space-y-3">
            {extraStays.length > 0 && (
              <div className="text-xs font-bold text-teal-900 bg-teal-50 px-2.5 py-1 rounded-lg border border-teal-200 inline-flex items-center gap-1.5">
                <span>Stay #1 (Initial Hotel)</span>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                    <Building2 className="w-3.5 h-3.5 text-teal-700" />
                    Select Hotel <span className="text-rose-500">*</span>
                  </label>
                  {onOpenSettingsHotels && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenSettingsHotels();
                      }}
                      className="text-[11px] text-teal-700 hover:text-teal-900 font-medium hover:underline"
                    >
                      + Manage Hotels
                    </button>
                  )}
                </div>
                <select
                  value={selectedHotelId || ''}
                  onChange={(e) => setSelectedHotelId(Number(e.target.value))}
                  className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                  required
                >
                  {hotels.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} {h.city ? `(${h.city})` : ''} {h.star_rating ? `• ${h.star_rating}★` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Room Type */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                    <BedDouble className="w-3.5 h-3.5 text-teal-700" />
                    Room Type <span className="text-rose-500">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setUseCustomRoom(!useCustomRoom)}
                    className="text-[11px] text-slate-500 hover:text-teal-700 underline"
                  >
                    {useCustomRoom ? 'Pick from list' : 'Custom type'}
                  </button>
                </div>

                {useCustomRoom ? (
                  <input
                    type="text"
                    value={customRoomName}
                    onChange={(e) => setCustomRoomName(e.target.value)}
                    placeholder="e.g. Deluxe Twin Bed, Executive Suite"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                ) : (
                  <select
                    value={selectedRoomTypeId || ''}
                    onChange={(e) => handleRoomSelect(Number(e.target.value))}
                    disabled={loadingRooms || hotelRooms.length === 0}
                    className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:bg-slate-100"
                  >
                    {hotelRooms.length === 0 ? (
                      <option value="">No pre-set rooms (click custom type)</option>
                    ) : (
                      hotelRooms.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} {r.price_per_night ? `— $${r.price_per_night}/night` : ''} (Cap: {r.capacity || 2})
                        </option>
                      ))
                    )}
                  </select>
                )}
              </div>
            </div>

            {/* Dates & Duration (Stay #1) */}
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                  Stay Dates & Quick Duration Presets
                </span>
                <div className="flex items-center gap-1">
                  {[1, 2, 3, 5, 7].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => checkInDate && setCheckOutDate(addDaysToDateStr(checkInDate, n))}
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                        nights === n
                          ? 'bg-teal-700 text-white border-teal-700 shadow-2xs'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-teal-50 hover:text-teal-800'
                      }`}
                    >
                      {n} {n === 1 ? 'Night' : 'Nights'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-teal-700" />
                    Check-in Date <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="date"
                    value={checkInDate}
                    onChange={(e) => setCheckInDate(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 font-medium"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-emerald-700" />
                    Check-out Date <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="date"
                    value={checkOutDate}
                    min={checkInDate}
                    onChange={(e) => setCheckOutDate(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 font-medium text-emerald-900"
                    required
                  />
                </div>

                <div className="flex flex-col justify-end">
                  <div className="px-3 py-2 bg-white rounded-xl border border-slate-200 flex items-center justify-between">
                    <span className="text-xs text-slate-500 flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-slate-400" />
                      Duration:
                    </span>
                    <span className="text-sm font-bold text-teal-800">
                      {nights} {nights === 1 ? 'Night' : 'Nights'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Extra Hotel Stays on Same Card (Multi-Hotel Assignment by Check-in & Check-out Date) */}
          <div className="space-y-3">
            {extraStays.map((ex, idx) => {
              const exNights = calculateStayNights(ex.check_in_date, ex.check_out_date);
              return (
                <div
                  key={ex.id}
                  className="p-4 bg-indigo-50/50 border border-indigo-200 rounded-xl space-y-3 relative"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-indigo-950 bg-indigo-100 px-2.5 py-0.5 rounded-md border border-indigo-200 flex items-center gap-1.5">
                      <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-700" />
                      <span>Stay #{idx + 2} (Hotel Change on Same Card)</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveExtraStay(ex.id)}
                      className="text-xs text-rose-600 hover:text-rose-800 flex items-center gap-1 font-semibold px-2 py-0.5 rounded hover:bg-rose-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                        Next Hotel <span className="text-rose-500">*</span>
                      </label>
                      <select
                        value={ex.hotel_id}
                        onChange={(e) => handleUpdateExtraStay(ex.id, { hotel_id: Number(e.target.value) })}
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-semibold"
                        required
                      >
                        {hotels.map((h) => (
                          <option key={h.id} value={h.id}>
                            {h.name} {h.city ? `(${h.city})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                        Room Type
                      </label>
                      <input
                        type="text"
                        value={ex.room_type_name}
                        onChange={(e) => handleUpdateExtraStay(ex.id, { room_type_name: e.target.value })}
                        placeholder="e.g. Standard Room, Deluxe Twin"
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                        Check-in Date <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="date"
                        value={ex.check_in_date}
                        onChange={(e) => handleUpdateExtraStay(ex.id, { check_in_date: e.target.value })}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-semibold"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                        Check-out Date <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="date"
                        value={ex.check_out_date}
                        min={ex.check_in_date}
                        onChange={(e) => handleUpdateExtraStay(ex.id, { check_out_date: e.target.value })}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-semibold text-emerald-900"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                        Stay Note ({exNights} {exNights === 1 ? 'Night' : 'Nights'})
                      </label>
                      <input
                        type="text"
                        value={ex.note}
                        onChange={(e) => handleUpdateExtraStay(ex.id, { note: e.target.value })}
                        placeholder="e.g. Changed hotel"
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
                      />
                    </div>
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              onClick={handleAddExtraStay}
              className="w-full py-2 px-3 bg-indigo-50/70 hover:bg-indigo-100/80 text-indigo-800 border border-dashed border-indigo-300 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-indigo-600" />
              <span>Add Another Hotel Stay by Check-in & Check-out Date (Same Card)</span>
            </button>
          </div>

          {/* Occupancy & Status & Price */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Guests</label>
              <input
                type="number"
                min="1"
                max="20"
                value={guestCount}
                onChange={(e) => setGuestCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Rooms</label>
              <input
                type="number"
                min="1"
                max="10"
                value={roomCount}
                onChange={(e) => setRoomCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as any)}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 font-medium"
              >
                <option value="Confirmed">Confirmed</option>
                <option value="Checked In">Checked In</option>
                <option value="Checked Out">Checked Out</option>
                <option value="Cancelled">Cancelled</option>
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-slate-600">Price / Payments</label>
                <button
                  type="button"
                  onClick={() => {
                    const trimmed = totalPrice.trim();
                    setTotalPrice(trimmed ? `${trimmed} + ` : '');
                  }}
                  title="Add another payment (+)"
                  className="text-[10px] font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 px-1.5 py-0.5 rounded flex items-center gap-0.5 transition"
                >
                  <Plus className="w-2.5 h-2.5" />
                  <span>Add +</span>
                </button>
              </div>
              <input
                type="text"
                placeholder="e.g. 200 + 100"
                value={totalPrice}
                onChange={(e) => setTotalPrice(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm font-medium focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
              {(() => {
                const parsed = parseHotelPriceInput(totalPrice);
                if (parsed.total === null) return null;
                return (
                  <div className="mt-1 text-[11px] flex items-center justify-between text-teal-800 bg-teal-50/80 px-2 py-0.5 rounded border border-teal-200/70">
                    <span className="truncate">
                      {parsed.steps.length > 1
                        ? `${parsed.steps.length} payments`
                        : 'Total'}
                    </span>
                    <span className="font-bold ml-1 shrink-0">= {parsed.total}</span>
                  </div>
                );
              })()}
            </div>
          </div>

          {/* Comments & Special Instructions */}
          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-teal-700" />
              Comment & Special Requests
            </label>
            <textarea
              rows={3}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Leave a comment for customer, flight transfer details, late arrival note, bed preferences, luggage handling instructions..."
              className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 placeholder:text-slate-400"
            />
          </div>

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 text-sm text-slate-600 hover:text-slate-800 hover:bg-slate-100 rounded-xl transition font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-sm font-semibold shadow-sm hover:shadow transition flex items-center gap-2 disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Assigning Hotel...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    {extraStays.length > 0
                      ? `Assign ${extraStays.length + 1} Hotels on Same Card`
                      : 'Assign Hotel & Schedule Checkout'}
                  </span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
