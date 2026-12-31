import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  Smartphone,
  Laptop,
  Trash2,
  LogOut,
  Loader2,
  X,
  CheckCircle2,
  AlertCircle,
  Clock,
  Calendar,
} from 'lucide-react';
import { api } from '../services/api';
import { TrustedDevice } from '../types';

interface TrustedDevicesModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCurrentDeviceRemoved?: () => void;
}

function isMobileDeviceName(name: string): boolean {
  return /iphone|ipad|android|mobile|tablet/i.test(name);
}

function formatDateTime(value: string): string {
  try {
    const parsed = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
    if (Number.isNaN(parsed.getTime())) return value;
    return parsed.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return value;
  }
}

function formatExpirySummary(value: string): string {
  try {
    const parsed = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
    if (Number.isNaN(parsed.getTime())) return value;
    const diffMs = parsed.getTime() - Date.now();
    if (diffMs <= 0) return 'Expires soon';
    const diffHours = Math.ceil(diffMs / (60 * 60 * 1000));
    const dateLabel = parsed.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
    if (diffHours < 24) {
      return `Password needed in ${diffHours}h (${dateLabel})`;
    }
    const diffDays = Math.ceil(diffHours / 24);
    return `Password needed in ${diffDays} ${diffDays === 1 ? 'day' : 'days'} (${dateLabel})`;
  } catch {
    return value;
  }
}

export const TrustedDevicesModal: React.FC<TrustedDevicesModalProps> = ({
  isOpen,
  onClose,
  onCurrentDeviceRemoved,
}) => {
  const [devices, setDevices] = useState<TrustedDevice[]>([]);
  const [ttlDays, setTtlDays] = useState(7);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadDevices = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getTrustedDevices();
      setDevices(res.devices || []);
      if (typeof res.ttl_days === 'number') setTtlDays(res.ttl_days);
    } catch (err: any) {
      setError(err?.message || 'Could not load your trusted devices.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setNotice(null);
      setError(null);
      void loadDevices();
    }
  }, [isOpen, loadDevices]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen && busyId === null && !revokingOthers) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, busyId, revokingOthers, onClose]);

  if (!isOpen) return null;

  const otherDevicesCount = devices.filter((d) => !d.is_current).length;

  const handleRemoveDevice = async (device: TrustedDevice) => {
    setBusyId(device.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.revokeTrustedDevice(device.id);
      if (res.removed_current) {
        onClose();
        if (onCurrentDeviceRemoved) {
          onCurrentDeviceRemoved();
        } else {
          await api.logout();
        }
        return;
      }
      setDevices((prev) => prev.filter((item) => item.id !== device.id));
      setNotice(res.message || 'Device removed and signed out.');
    } catch (err: any) {
      setError(err?.message || 'Failed to remove trusted device.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeOthers = async () => {
    setRevokingOthers(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.revokeOtherTrustedDevices();
      setDevices((prev) => prev.filter((item) => item.is_current));
      setNotice(res.message || 'All other trusted devices were signed out.');
    } catch (err: any) {
      setError(err?.message || 'Failed to sign out other devices.');
    } finally {
      setRevokingOthers(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 cursor-pointer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && busyId === null && !revokingOthers) onClose();
      }}
    >
      <div
        className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && busyId === null && !revokingOthers) onClose();
        }}
      />

      <div
        className="relative bg-white rounded-2xl shadow-xl border border-slate-200 max-w-lg w-full max-h-[88dvh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 cursor-default"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-100 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 bg-emerald-100 text-emerald-700 rounded-xl shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-base text-slate-900">Trusted Devices</h3>
              <p className="text-xs text-slate-500 leading-snug mt-0.5">
                Devices stay remembered for {ttlDays} days so you only enter your password once a week.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busyId !== null || revokingOthers}
            aria-label="Close trusted devices"
            className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition cursor-pointer shrink-0 disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-3">
          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-2 text-xs text-rose-800">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="flex-1 font-medium">{error}</div>
            </div>
          )}

          {notice && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-2 text-xs text-emerald-800">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div className="flex-1 font-medium">{notice}</div>
            </div>
          )}

          {loading ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin text-sky-600" />
              <span className="text-xs font-medium">Loading your trusted devices...</span>
            </div>
          ) : devices.length === 0 ? (
            <div className="py-8 px-4 text-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70">
              <ShieldCheck className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-700">No trusted devices saved</p>
              <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                Keep &ldquo;Trust this device for {ttlDays} days&rdquo; checked the next time you sign in to remember a browser.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {devices.map((device) => {
                const isMobile = isMobileDeviceName(device.device_name);
                const DeviceIcon = isMobile ? Smartphone : Laptop;
                const isBusy = busyId === device.id;

                return (
                  <div
                    key={device.id}
                    className={`p-3.5 rounded-xl border transition flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      device.is_current
                        ? 'bg-sky-50/60 border-sky-200'
                        : 'bg-white border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className={`p-2 rounded-lg shrink-0 ${
                          device.is_current
                            ? 'bg-sky-100 text-sky-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        <DeviceIcon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-bold text-slate-900 truncate">
                            {device.device_name}
                          </span>
                          {device.is_current && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-700 text-white">
                              This device
                            </span>
                          )}
                        </div>
                        <div className="mt-1 space-y-0.5 text-[11px] text-slate-500">
                          <div className="flex items-center gap-1.5">
                            <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                            <span>
                              Last active: <span className="font-medium text-slate-700">{formatDateTime(device.last_used_at)}</span>
                              {device.ip_address ? ` · ${device.ip_address}` : ''}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
                            <span className="font-medium text-emerald-700">
                              {formatExpirySummary(device.expires_at)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleRemoveDevice(device)}
                      disabled={isBusy || revokingOthers}
                      className="self-end sm:self-center inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-semibold whitespace-nowrap transition cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : device.is_current ? (
                        <LogOut className="w-3.5 h-3.5" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                      <span>{device.is_current ? 'Remove & Log out' : 'Remove'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-3.5 bg-slate-50 border-t border-slate-100 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2 shrink-0">
          {otherDevicesCount > 0 ? (
            <button
              type="button"
              onClick={() => void handleRevokeOthers()}
              disabled={revokingOthers || busyId !== null}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {revokingOthers ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <LogOut className="w-3.5 h-3.5" />
              )}
              <span>Sign out other devices ({otherDevicesCount})</span>
            </button>
          ) : (
            <span className="text-[11px] text-slate-500 text-center sm:text-left">
              Changing your password clears all trusted devices.
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            disabled={busyId !== null || revokingOthers}
            className="w-full sm:w-auto px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold transition cursor-pointer disabled:opacity-50"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
