import React, { useState, useEffect } from 'react';
import { X, Calendar, FileCheck, Loader2, AlertCircle, AlertTriangle, Plane } from 'lucide-react';
import { api } from '../services/api';
import { VisaType, Client, ApplicationStatus, ALL_APPLICATION_STATUSES } from '../types';
import { ClientSelectSearch } from './ClientSelectSearch';
import { buildNotesWithFlightSchedule } from '../utils/flightSchedule';

interface NewApplicationModalProps {
  isOpen: boolean;
  onClose: () => void;
  clientId?: number;
  clientName?: string;
  clients?: Client[];
  onApplicationCreated: () => void;
}

export const NewApplicationModal: React.FC<NewApplicationModalProps> = ({
  isOpen,
  onClose,
  clientId,
  clientName,
  clients = [],
  onApplicationCreated,
}) => {
  const [selectedClientId, setSelectedClientId] = useState<number | ''>(clientId || '');
  const [visaTypes, setVisaTypes] = useState<VisaType[]>([]);
  const [selectedVisaTypeId, setSelectedVisaTypeId] = useState<number | ''>('');
  const [status, setStatus] = useState<ApplicationStatus>('Upcoming');
  const [deliveryDate, setDeliveryDate] = useState('');
  const [flightDepartureDate, setFlightDepartureDate] = useState('');
  const [flightDepartureTime, setFlightDepartureTime] = useState('');
  const [flightArrivalDate, setFlightArrivalDate] = useState('');
  const [flightArrivalTime, setFlightArrivalTime] = useState('');
  const [notes, setNotes] = useState('');
  const [assignedUserId, setAssignedUserId] = useState<number | ''>(2);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (isOpen) {
      setSelectedClientId(clientId || '');
      setStatus('Upcoming');
      setDeliveryDate('');
      setFlightDepartureDate('');
      setFlightDepartureTime('');
      setFlightArrivalDate('');
      setFlightArrivalTime('');
      setNotes('');
      setError(null);
      api.getVisaTypes(true).then((vts) => {
        setVisaTypes(vts);
        if (vts.length > 0) {
          setSelectedVisaTypeId(vts[0].id);
        } else {
          setSelectedVisaTypeId('');
        }
      }).catch((err) => console.error('Failed to load visa types:', err));
    }
  }, [isOpen, clientId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClientId) {
      setError('Please select a client');
      return;
    }
    if (!selectedVisaTypeId) {
      setError('Please select a visa type');
      return;
    }
    const requiresDeliveryDate = status === 'Pending Collection';
    if (requiresDeliveryDate && !deliveryDate) {
      setError(`Please specify a collection / delivery date for ${status} status`);
      return;
    }

    setSubmitting(true);
    try {
      const effectiveDeliveryDate =
        status === 'Upcoming'
          ? flightArrivalDate || undefined
          : deliveryDate
          ? deliveryDate
          : undefined;

      const finalNotes =
        status === 'Upcoming'
          ? buildNotesWithFlightSchedule(notes, {
              departureDate: flightDepartureDate,
              departureTime: flightDepartureTime,
              arrivalDate: flightArrivalDate,
              arrivalTime: flightArrivalTime,
            }) || undefined
          : notes || undefined;

      await api.createApplication({
        client_id: Number(selectedClientId),
        visa_type_id: Number(selectedVisaTypeId),
        status,
        delivery_date: effectiveDeliveryDate,
        notes: finalNotes,
        assigned_user_id: assignedUserId ? Number(assignedUserId) : undefined,
      });

      onApplicationCreated();
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to create application');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 cursor-pointer"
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
        className="relative bg-white rounded-2xl shadow-xl border border-slate-200 max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150 cursor-default"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <FileCheck className="w-5 h-5 text-sky-400" />
            <h2 className="font-bold text-base">New China Visa Application</h2>
          </div>
          <button onClick={onClose} className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto flex-1">
          {error && (
            <div className="p-3 bg-red-50 text-red-700 text-xs rounded-lg flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Client Selector (if not preselected) */}
          <div>
            {clientId && clientName ? (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Client <span className="text-red-500">*</span>
                </label>
                <div className="px-3.5 py-2.5 bg-slate-100 rounded-xl text-sm font-semibold text-slate-800 border border-slate-200">
                  {clientName}
                </div>
              </div>
            ) : (
              <ClientSelectSearch
                clients={clients}
                selectedClientId={selectedClientId}
                onSelectClient={(id) => setSelectedClientId(id)}
                required={true}
                label="Client"
                placeholder="Search by passport number, name, or Client ID..."
              />
            )}
          </div>

          {/* Visa Type */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              China Visa Type <span className="text-red-500">*</span>
            </label>
            <select
              required
              value={selectedVisaTypeId}
              onChange={(e) => setSelectedVisaTypeId(e.target.value ? Number(e.target.value) : '')}
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-800"
            >
              {visaTypes.length === 0 && <option value="">Loading Visa Types...</option>}
              {visaTypes.map((vt) => (
                <option key={vt.id} value={vt.id}>
                  {vt.name}
                </option>
              ))}
            </select>
          </div>

          {/* Initial Status */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Initial Status</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as ApplicationStatus)}
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-800"
            >
              {ALL_APPLICATION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          {/* Optional Flight Departure & Arrival (Upcoming Client Date) */}
          {status === 'Upcoming' && (
            <div className="p-3.5 bg-sky-50 border border-sky-200 rounded-xl space-y-2.5 animate-in fade-in">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-sky-950 flex items-center gap-1.5">
                  <Plane className="w-4 h-4 text-sky-600" />
                  <span>Flight Departure &amp; Arrival (Upcoming Client)</span>
                  <span className="text-[11px] font-normal text-sky-700">(Optional)</span>
                </label>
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
              </div>
              <p className="text-[11px] text-sky-800">
                Optional: The <strong>Arrival Date</strong> serves as the <strong>Upcoming Client Date</strong> in the Calendar and appears under the status tag.
              </p>

              <div className="p-2.5 bg-white/90 border border-sky-200/80 rounded-lg space-y-1.5">
                <span className="text-[10px] font-bold text-slate-700 uppercase tracking-wider block">
                  Flight Departure (Optional)
                </span>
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

              <div className="p-2.5 bg-white/90 border border-sky-300 rounded-lg space-y-1.5">
                <span className="text-[10px] font-bold text-sky-900 uppercase tracking-wider block">
                  Flight Arrival — Upcoming Client Date (Optional)
                </span>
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
          )}

          {/* Conditional Delivery / Collection Date */}
          {status === 'Pending Collection' && (
            <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2 animate-in fade-in">
              <label className="block text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-emerald-600" />
                <span>Collection Date / Scheduled Delivery</span> <span className="text-red-500">*</span>
              </label>
              <p className="text-[11px] text-emerald-800">
                Saving this date will automatically create a linked collection task in the internal calendar!
              </p>
              <input
                type="date"
                required
                value={deliveryDate}
                onChange={(e) => setDeliveryDate(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-lg text-sm text-slate-900"
              />
            </div>
          )}

          {status === 'Online Review Completed' && (
            <div
              className={`p-3.5 border rounded-xl space-y-2 animate-in fade-in ${
                deliveryDate
                  ? 'bg-emerald-50 border-emerald-200'
                  : 'bg-amber-50 border-amber-300'
              }`}
            >
              <div className="flex items-center justify-between">
                <label
                  className={`block text-xs font-bold flex items-center gap-1.5 ${
                    deliveryDate ? 'text-emerald-900' : 'text-amber-950'
                  }`}
                >
                  {deliveryDate ? (
                    <Calendar className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 animate-pulse" />
                  )}
                  <span>Scheduled Delivery Date</span>
                  <span className="text-[11px] font-normal text-amber-800">(Optional)</span>
                </label>
                {deliveryDate && (
                  <button
                    type="button"
                    onClick={() => setDeliveryDate('')}
                    className="text-[11px] text-emerald-700 hover:text-emerald-900 underline cursor-pointer"
                  >
                    Clear date
                  </button>
                )}
              </div>
              {deliveryDate ? (
                <p className="text-[11px] text-emerald-800">
                  Saving this date will automatically create a linked delivery task in the internal calendar!
                </p>
              ) : (
                <p className="text-[11px] text-amber-900">
                  Optional: If left blank, a <strong>Warning Sign &amp; Reminder</strong> will be shown on this application until you set the delivery date.
                </p>
              )}
              <input
                type="date"
                value={deliveryDate}
                onChange={(e) => setDeliveryDate(e.target.value)}
                className={`w-full px-3 py-2 bg-white rounded-lg text-sm text-slate-900 ${
                  deliveryDate ? 'border border-emerald-300' : 'border border-amber-300'
                }`}
              />
            </div>
          )}

          {/* Notes */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Application Remarks / Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Case details, specific consular requests, travel dates..."
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-800"
            />
          </div>

          {/* Action Buttons */}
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
              <span>Create Application</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
