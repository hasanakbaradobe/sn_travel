import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Calendar,
  CheckCircle2,
  Clock,
  Loader2,
  AlertCircle,
  AlertTriangle,
  Sparkles,
  Plane,
  FileCheck2,
} from 'lucide-react';
import { api } from '../services/api';
import { ApplicationStatus, ALL_APPLICATION_STATUSES, VisaApplication, VisaType } from '../types';
import { STATUS_CONFIG } from '../utils/status';
import {
  parseFlightSchedule,
  buildNotesWithFlightSchedule,
  stripFlightScheduleTags,
} from '../utils/flightSchedule';

interface ApplicationStatusModalProps {
  isOpen: boolean;
  onClose: () => void;
  application: VisaApplication | null;
  visaTypes?: VisaType[];
  onStatusUpdated: (updatedApp?: VisaApplication) => void;
}

export const ApplicationStatusModal: React.FC<ApplicationStatusModalProps> = ({
  isOpen,
  onClose,
  application,
  visaTypes: propVisaTypes,
  onStatusUpdated,
}) => {
  const [currentStatus, setCurrentStatus] = useState<ApplicationStatus>('Upcoming');
  const [selectedVisaTypeId, setSelectedVisaTypeId] = useState<number>(0);
  const [availableVisaTypes, setAvailableVisaTypes] = useState<VisaType[]>(propVisaTypes || []);
  const [deliveryDate, setDeliveryDate] = useState<string>('');
  const [flightDepartureDate, setFlightDepartureDate] = useState<string>('');
  const [flightDepartureTime, setFlightDepartureTime] = useState<string>('');
  const [flightArrivalDate, setFlightArrivalDate] = useState<string>('');
  const [flightArrivalTime, setFlightArrivalTime] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showReturnedWarning, setShowReturnedWarning] = useState(false);

  useEffect(() => {
    if (propVisaTypes && propVisaTypes.length > 0) {
      setAvailableVisaTypes(propVisaTypes);
    } else if (isOpen && availableVisaTypes.length === 0) {
      api.getVisaTypes().then(setAvailableVisaTypes).catch(() => {});
    }
  }, [propVisaTypes, isOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const initializedAppIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isOpen || !application) {
      initializedAppIdRef.current = null;
      return;
    }
    if (initializedAppIdRef.current === application.id) {
      return;
    }
    initializedAppIdRef.current = application.id;
    setCurrentStatus(application.status);
    setSelectedVisaTypeId(application.visa_type_id);
    const parsedFlight = parseFlightSchedule(
      application.notes,
      application.status === 'Upcoming' ? application.delivery_date : null
    );
    setFlightDepartureDate(parsedFlight.departureDate);
    setFlightDepartureTime(parsedFlight.departureTime);
    setFlightArrivalDate(parsedFlight.arrivalDate);
    setFlightArrivalTime(parsedFlight.arrivalTime);
    setDeliveryDate(
      application.status !== 'Upcoming' && application.delivery_date
        ? String(application.delivery_date).slice(0, 10)
        : ''
    );
    setNotes(parsedFlight.cleanNotes || '');
    setError(null);
    setShowReturnedWarning(false);
  }, [application, isOpen]);

  if (!isOpen || !application) return null;

  const isDateRequiredStatus = currentStatus === 'Pending Collection';
  const isOnlineReviewCompleted = currentStatus === 'Online Review Completed';
  const isPrepOrReviewStatus =
    currentStatus === 'Need to Prepare' ||
    currentStatus === 'Prepared' ||
    currentStatus === 'Under Review' ||
    currentStatus === 'File Missing' ||
    currentStatus === 'Modify';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDateRequiredStatus && !deliveryDate) {
      setError(`Please select a Collection / Delivery Date when status is ${currentStatus}`);
      return;
    }

    if (currentStatus === 'Returned' && !showReturnedWarning) {
      setShowReturnedWarning(true);
      return;
    }

    await performSave();
  };

  const performSave = async () => {
    setSubmitting(true);
    try {
      const effectiveDeliveryDate =
        currentStatus === 'Upcoming'
          ? flightArrivalDate || null
          : isPrepOrReviewStatus
          ? null
          : isDateRequiredStatus || isOnlineReviewCompleted || currentStatus === 'Rejected'
          ? deliveryDate || null
          : deliveryDate || null;

      const finalNotes =
        currentStatus === 'Upcoming'
          ? buildNotesWithFlightSchedule(notes.trim(), {
              departureDate: flightDepartureDate,
              departureTime: flightDepartureTime,
              arrivalDate: flightArrivalDate,
              arrivalTime: flightArrivalTime,
            })
          : stripFlightScheduleTags(notes).trim();

      let updatedApp = await api.updateApplicationStatus(
        application.id,
        currentStatus,
        effectiveDeliveryDate,
        finalNotes
      );

      if (selectedVisaTypeId && Number(selectedVisaTypeId) !== Number(application.visa_type_id)) {
        updatedApp = await api.updateApplication(application.id, {
          visa_type_id: Number(selectedVisaTypeId),
        });
      }

      onStatusUpdated(updatedApp);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to update status');
      setShowReturnedWarning(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 cursor-pointer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      />
      <div
        className="relative bg-white rounded-2xl shadow-xl border border-slate-200 max-w-lg w-full max-h-[92dvh] sm:max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150 cursor-default"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 bg-slate-900 text-white flex items-center justify-between shrink-0 gap-2">
          <div className="min-w-0">
            <div className="text-xs text-sky-400 font-mono font-medium truncate">{application.application_id}</div>
            <h2 className="font-bold text-sm sm:text-base leading-snug">Update Application Status &amp; Visa Type</h2>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 shrink-0 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1">
          {error && (
            <div className="p-3 bg-red-50 text-red-700 text-xs rounded-lg flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Visa Category / Type Selector */}
          {availableVisaTypes.length > 0 && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <FileCheck2 className="w-3.5 h-3.5 text-sky-600" />
                <span>Visa Category / Type</span>
              </label>
              <select
                value={String(selectedVisaTypeId || application.visa_type_id)}
                onChange={(e) => setSelectedVisaTypeId(Number(e.target.value))}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-600 cursor-pointer"
              >
                {availableVisaTypes.map((vt) => (
                  <option key={vt.id} value={String(vt.id)}>
                    {vt.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Select Current Visa Status
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto p-1 border border-slate-200 rounded-xl bg-slate-50/50">
              {ALL_APPLICATION_STATUSES.map((st) => {
                const config = STATUS_CONFIG[st];
                const isSelected = currentStatus === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setCurrentStatus(st)}
                    className={`text-left p-2.5 rounded-lg border text-xs transition flex items-center justify-between ${
                      isSelected
                        ? `${config.bgClass} ${config.textClass} ${config.borderClass} font-semibold ring-2 ring-sky-500/20 shadow-xs`
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${config.dotClass}`} />
                      <span>{st}</span>
                    </div>
                    {isSelected && <CheckCircle2 className="w-3.5 h-3.5" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Returned Notice */}
          {currentStatus === 'Returned' && (
            <div className="p-3.5 bg-emerald-50 border border-emerald-300 rounded-xl space-y-1 animate-in fade-in">
              <div className="flex items-center gap-1.5 font-bold text-xs text-emerald-950">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Finalizing as Returned</span>
              </div>
              <p className="text-[11px] text-emerald-800 leading-relaxed">
                Marking this application as <strong>Returned</strong> indicates the passport/visa process has concluded. Once saved, this case will be finalized and archived from the active applications queue.
              </p>
            </div>
          )}

          {/* Special Delivery / Collection / Upcoming Date Container */}
          {isDateRequiredStatus ? (
            <div className="p-3.5 sm:p-4 bg-emerald-50 border border-emerald-300 rounded-xl space-y-2 animate-in fade-in duration-150">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2">
                <label className="text-xs font-bold text-emerald-950 flex flex-wrap items-center gap-1.5 leading-snug">
                  <Calendar className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>Collection Date / Scheduled Delivery</span>
                  <span className="text-red-500">*</span>
                </label>
                <span className="text-[10px] bg-emerald-200 text-emerald-900 font-semibold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 whitespace-nowrap self-start sm:self-center shrink-0">
                  <Sparkles className="w-2.5 h-2.5 shrink-0" /> Auto-creates Task
                </span>
              </div>
              <p className="text-[11px] text-emerald-800">
                Status is <strong className="font-bold">{currentStatus}</strong>. Saving a date will automatically create/update task:{' '}
                <strong className="font-semibold">
                  Pending Collection - {application.client_name || 'Client'}
                </strong>{' '}
                in the Calendar.
              </p>
              <input
                type="date"
                required
                value={deliveryDate}
                onChange={(e) => setDeliveryDate(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-emerald-400 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          ) : isOnlineReviewCompleted ? (
            <div
              className={`p-3.5 sm:p-4 border rounded-xl space-y-2.5 animate-in fade-in duration-150 ${
                deliveryDate
                  ? 'bg-emerald-50 border-emerald-300'
                  : 'bg-amber-50 border-amber-300'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <label
                  className={`text-xs font-bold flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-snug ${
                    deliveryDate ? 'text-emerald-950' : 'text-amber-950'
                  }`}
                >
                  {deliveryDate ? (
                    <Calendar className="w-4 h-4 text-emerald-700 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 animate-pulse shrink-0" />
                  )}
                  <span className="whitespace-nowrap">Scheduled Delivery Date</span>
                  <span
                    className={`text-[11px] font-medium whitespace-nowrap ${
                      deliveryDate ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    (Optional — Recommended)
                  </span>
                </label>
                <div className="flex items-center justify-between sm:justify-end gap-2 self-start sm:self-center shrink-0">
                  {deliveryDate && (
                    <button
                      type="button"
                      onClick={() => setDeliveryDate('')}
                      className="text-[11px] font-semibold text-emerald-700 hover:text-emerald-900 underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                  <span
                    className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
                      deliveryDate
                        ? 'bg-emerald-200 text-emerald-900'
                        : 'bg-amber-200 text-amber-900'
                    }`}
                  >
                    {deliveryDate ? (
                      <>
                        <Sparkles className="w-2.5 h-2.5 shrink-0" /> Auto-creates Task
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-2.5 h-2.5 shrink-0" /> Reminder Active if Blank
                      </>
                    )}
                  </span>
                </div>
              </div>
              {deliveryDate ? (
                <p className="text-[11px] text-emerald-800">
                  Saving this date will automatically create/update task:{' '}
                  <strong className="font-semibold">
                    Delivery - {application.client_name || 'Client'}
                  </strong>{' '}
                  in the Calendar.
                </p>
              ) : (
                <div className="flex items-start gap-2 text-[11px] text-amber-900 bg-amber-100/70 border border-amber-300/80 rounded-lg p-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    <strong>No Delivery Date Set:</strong> You can save now without a date, and the system will display a <strong>Warning Sign &amp; Persistent Reminder</strong> until you schedule the delivery date.
                  </span>
                </div>
              )}
              <input
                type="date"
                value={deliveryDate}
                onChange={(e) => setDeliveryDate(e.target.value)}
                className={`w-full px-3 py-2 bg-white rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 ${
                  deliveryDate
                    ? 'border border-emerald-400 focus:ring-emerald-500'
                    : 'border border-amber-400 focus:ring-amber-500'
                }`}
              />
            </div>
          ) : currentStatus === 'Upcoming' ? (
            <div className="p-4 bg-sky-50 border border-sky-200 rounded-xl space-y-3 animate-in fade-in duration-150">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-xs font-bold text-sky-950 flex items-center gap-1.5">
                  <Plane className="w-4 h-4 text-sky-600" />
                  <span>Flight Departure &amp; Arrival (Upcoming Client)</span>
                  <span className="text-[11px] font-normal text-sky-700">(Optional)</span>
                </label>
                <div className="flex items-center gap-2">
                  {(flightDepartureDate || flightDepartureTime || flightArrivalDate || flightArrivalTime) && (
                    <button
                      type="button"
                      onClick={() => {
                        setFlightDepartureDate('');
                        setFlightDepartureTime('');
                        setFlightArrivalDate('');
                        setFlightArrivalTime('');
                      }}
                      className="text-[11px] text-sky-700 hover:text-sky-900 underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                  <span className="text-[10px] bg-sky-200 text-sky-900 font-semibold px-2 py-0.5 rounded-full flex items-center gap-1">
                    <Sparkles className="w-2.5 h-2.5" /> Arrival Syncs Calendar
                  </span>
                </div>
              </div>
              <p className="text-[11px] text-sky-800 leading-relaxed">
                Optional: Set the client&apos;s flight departure and arrival schedule. The <strong>Arrival Date</strong> will serve as the <strong>Upcoming Client Date</strong> in the Calendar and will be displayed under the <strong>Upcoming</strong> status tag.
              </p>

              {/* Flight Departure Date & Time */}
              <div className="p-2.5 bg-white/90 border border-sky-200/80 rounded-lg space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                    Flight Departure (Optional)
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                      Departure Date
                    </label>
                    <input
                      type="date"
                      value={flightDepartureDate}
                      onChange={(e) => setFlightDepartureDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-white border border-sky-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                      Departure Time (24-Hour)
                    </label>
                    <div className="flex items-center gap-1 bg-white border border-sky-300 rounded-lg px-2 py-1 focus-within:ring-2 focus-within:ring-sky-500">
                      <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0 mr-0.5" />
                      <select
                        aria-label="Departure Hour (24h)"
                        value={flightDepartureTime ? flightDepartureTime.split(':')[0] || '' : ''}
                        onChange={(e) => {
                          const h = e.target.value;
                          if (!h) {
                            setFlightDepartureTime('');
                          } else {
                            const m = flightDepartureTime ? flightDepartureTime.split(':')[1] || '00' : '00';
                            setFlightDepartureTime(`${h}:${m}`);
                          }
                        }}
                        className="bg-transparent font-mono font-bold text-xs text-slate-900 focus:outline-none cursor-pointer flex-1 text-center"
                      >
                        <option value="">HH</option>
                        {Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0')).map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                      <span className="font-mono font-bold text-slate-400">:</span>
                      <select
                        aria-label="Departure Minute"
                        value={flightDepartureTime ? flightDepartureTime.split(':')[1] || '00' : ''}
                        onChange={(e) => {
                          const m = e.target.value;
                          const h = flightDepartureTime ? flightDepartureTime.split(':')[0] || '00' : '00';
                          if (!m && !flightDepartureTime) {
                            setFlightDepartureTime('');
                          } else {
                            setFlightDepartureTime(`${h}:${m || '00'}`);
                          }
                        }}
                        className="bg-transparent font-mono font-bold text-xs text-slate-900 focus:outline-none cursor-pointer flex-1 text-center"
                      >
                        <option value="">MM</option>
                        {Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0')).map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                      <span className="text-[10px] font-bold text-slate-400 ml-0.5">24H</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Flight Arrival Date & Time (Upcoming Client Date) */}
              <div className="p-2.5 bg-white/90 border border-sky-300 rounded-lg space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-sky-900 uppercase tracking-wider">
                    Flight Arrival — Upcoming Client Date (Optional)
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-sky-800 mb-0.5">
                      Arrival Date (Upcoming Date)
                    </label>
                    <input
                      type="date"
                      value={flightArrivalDate}
                      onChange={(e) => setFlightArrivalDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-white border border-sky-400 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-sky-800 mb-0.5">
                      Arrival Time (24-Hour)
                    </label>
                    <div className="flex items-center gap-1 bg-white border border-sky-400 rounded-lg px-2 py-1 focus-within:ring-2 focus-within:ring-sky-500">
                      <Clock className="w-3.5 h-3.5 text-sky-600 shrink-0 mr-0.5" />
                      <select
                        aria-label="Arrival Hour (24h)"
                        value={flightArrivalTime ? flightArrivalTime.split(':')[0] || '' : ''}
                        onChange={(e) => {
                          const h = e.target.value;
                          if (!h) {
                            setFlightArrivalTime('');
                          } else {
                            const m = flightArrivalTime ? flightArrivalTime.split(':')[1] || '00' : '00';
                            setFlightArrivalTime(`${h}:${m}`);
                          }
                        }}
                        className="bg-transparent font-mono font-bold text-xs text-slate-900 focus:outline-none cursor-pointer flex-1 text-center"
                      >
                        <option value="">HH</option>
                        {Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0')).map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                      <span className="font-mono font-bold text-sky-400">:</span>
                      <select
                        aria-label="Arrival Minute"
                        value={flightArrivalTime ? flightArrivalTime.split(':')[1] || '00' : ''}
                        onChange={(e) => {
                          const m = e.target.value;
                          const h = flightArrivalTime ? flightArrivalTime.split(':')[0] || '00' : '00';
                          if (!m && !flightArrivalTime) {
                            setFlightArrivalTime('');
                          } else {
                            setFlightArrivalTime(`${h}:${m || '00'}`);
                          }
                        }}
                        className="bg-transparent font-mono font-bold text-xs text-slate-900 focus:outline-none cursor-pointer flex-1 text-center"
                      >
                        <option value="">MM</option>
                        {Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0')).map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                      <span className="text-[10px] font-bold text-sky-600 ml-0.5">24H</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : isPrepOrReviewStatus && application.delivery_date ? (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Changing status to <strong>{currentStatus}</strong> will automatically remove the scheduled Upcoming entry from Calendar &amp; Tasks.
                </span>
              </div>
            </div>
          ) : application.delivery_date ? (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-slate-400" />
                <span>Existing scheduled date on file: <strong className="text-slate-800">{application.delivery_date}</strong></span>
              </div>
              <span className="text-[11px] text-slate-500">(Retained in history)</span>
            </div>
          ) : null}

          {/* Change reason / Notes */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Remarks / Reason for Status Change
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Scanned COVA receipt, appointment rescheduled, visa stamped by embassy..."
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-800"
            />
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm text-slate-600 hover:text-slate-800 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-sm font-semibold shadow-sm flex items-center gap-2"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              <span>Save Status Change</span>
            </button>
          </div>
        </form>

        {/* Warning Confirmation when marking as Returned */}
        {showReturnedWarning && (
          <div className="absolute inset-0 z-50 bg-slate-900/80 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in">
            <div className="bg-white rounded-2xl p-6 max-w-sm w-full space-y-4 shadow-2xl border border-slate-200 animate-in zoom-in-95">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">Are you sure?</h3>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Once marked as <strong className="text-emerald-700 font-semibold">Returned</strong>, this application is finalized and will <strong>no longer be listed on the active applications page list</strong>.
                  </p>
                </div>
              </div>
              <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setShowReturnedWarning(false)}
                  className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={performSave}
                  className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shadow-sm transition flex items-center gap-1.5 active:scale-95"
                >
                  {submitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>Yes, Confirm Returned</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
