import React, { useState, useRef, useEffect } from 'react';
import {
  Search,
  Plus,
  Menu,
  Shield,
  ExternalLink,
  ChevronDown,
  Sparkles,
  LogOut,
  KeyRound,
  ShieldCheck,
  AlertTriangle,
  Calendar,
  X,
} from 'lucide-react';
import { User, DatabaseStatus, VisaApplication } from '../types';
import { PWAInstallButton, OfflineIndicator } from './PWAInstallButton';
import { ClientAvatar } from './ClientAvatar';

interface HeaderProps {
  currentUser: User | null;
  onLogout: () => void;
  onOpenChangePassword?: () => void;
  onOpenTrustedDevices?: () => void;
  users?: User[];
  onOpenNewClient: () => void;
  onOpenPassportScanner?: () => void;
  onOpenDbModal: () => void;
  dbStatus: DatabaseStatus | null;
  onGlobalSearch: (query: string) => void;
  searchQuery: string;
  onToggleMobileSidebar: () => void;
  onOpenCommandPalette?: () => void;
  missingDeliveryApps?: VisaApplication[];
  onOpenStatusModal?: (applicationId: number) => void;
  onNavigateApplications?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  currentUser,
  onLogout,
  onOpenChangePassword,
  onOpenTrustedDevices,
  users,
  onOpenNewClient,
  onOpenPassportScanner,
  onOpenDbModal,
  dbStatus,
  onGlobalSearch,
  searchQuery,
  onToggleMobileSidebar,
  onOpenCommandPalette,
  missingDeliveryApps = [],
  onOpenStatusModal,
  onNavigateApplications,
}) => {
  const [userDropdownOpen, setUserDropdownOpen] = useState(false);
  const [reminderDropdownOpen, setReminderDropdownOpen] = useState(false);
  const userDropdownRef = useRef<HTMLDivElement>(null);
  const reminderDropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Global hotkey: Cmd+K / Ctrl+K opens Command Palette
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        if (onOpenCommandPalette) {
          onOpenCommandPalette();
        } else {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [onOpenCommandPalette]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (userDropdownRef.current && !userDropdownRef.current.contains(e.target as Node)) {
        setUserDropdownOpen(false);
      }
      if (reminderDropdownRef.current && !reminderDropdownRef.current.contains(e.target as Node)) {
        setReminderDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setUserDropdownOpen(false);
        setReminderDropdownOpen(false);
      }
    };
    if (userDropdownOpen || reminderDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [userDropdownOpen, reminderDropdownOpen]);

  return (
    <header className="h-16 bg-white/95 backdrop-blur-md border-b border-slate-200/80 sticky top-0 z-30 flex items-center justify-between gap-2 px-3 sm:px-6 transition-all">
      {/* Left: Mobile hamburger & Global Search */}
      <div className="flex items-center gap-2 sm:gap-3 flex-1 min-w-0 max-w-2xl">
        <button
          onClick={onToggleMobileSidebar}
          className="lg:hidden p-2 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
          aria-label="Toggle navigation menu"
        >
          <Menu className="w-5 h-5" />
        </button>

        {/* Global Search Input */}
        <div className="relative w-full max-w-md min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onGlobalSearch(e.target.value)}
            onFocus={() => {
              if (onOpenCommandPalette && !searchQuery) {
                onOpenCommandPalette();
              }
            }}
            placeholder="Search client, passport, ID..."
            className="w-full pl-9 pr-10 sm:pr-14 py-2 bg-slate-50/90 hover:bg-slate-100/70 border border-slate-200 rounded-xl text-xs sm:text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-600 focus:bg-white transition-all shadow-2xs"
          />
          {searchQuery ? (
            <button
              onClick={() => onGlobalSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-slate-400 hover:text-slate-600 px-1.5 py-0.5 rounded hover:bg-slate-200/60 transition-colors"
            >
              Clear
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              title="Open Command Palette (Cmd+K)"
              className="hidden sm:flex absolute right-2.5 top-1/2 -translate-y-1/2 items-center gap-0.5 text-[10px] font-mono text-slate-400 hover:text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 px-1.5 py-0.5 rounded shadow-2xs transition-colors cursor-pointer"
            >
              <span className="text-[9px]">⌘</span>K
            </button>
          )}
        </div>
      </div>

      {/* Right: Missing Delivery Date Reminder + Quick Create Client + User Role Menu */}
      <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
        <OfflineIndicator />

        {/* Persistent Delivery Date Reminder Pill & Popover */}
        {missingDeliveryApps.length > 0 && (
          <div className="relative" ref={reminderDropdownRef}>
            <button
              type="button"
              onClick={() => setReminderDropdownOpen((prev) => !prev)}
              aria-expanded={reminderDropdownOpen}
              aria-label={`${missingDeliveryApps.length} application(s) missing delivery date`}
              title={`${missingDeliveryApps.length} application(s) in Online Review Completed missing a delivery date`}
              className="relative flex items-center justify-center gap-1.5 h-9 w-9 sm:w-auto sm:h-auto px-2 sm:px-2.5 py-2 sm:py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-xl sm:rounded-lg text-xs font-bold shadow-2xs transition cursor-pointer active:scale-95"
            >
              <AlertTriangle className="w-4 h-4 text-amber-600 animate-pulse shrink-0" />
              <span className="hidden lg:inline">Delivery Date Needed</span>
              <span className="absolute -top-1 -right-1 z-10 inline-flex items-center justify-center min-w-[17px] h-[17px] px-1 rounded-full bg-amber-600 text-white text-[10px] font-bold tabular-nums leading-none ring-2 ring-white shadow-xs shrink-0 sm:static sm:min-w-[20px] sm:h-5 sm:px-1.5 sm:text-[11px] sm:ring-0 sm:shadow-none">
                {missingDeliveryApps.length}
              </span>
            </button>

            {reminderDropdownOpen && (
              <div className="fixed left-3 right-3 top-[4.25rem] w-auto sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-1.5 sm:w-96 max-w-[calc(100vw-1.5rem)] bg-white border border-amber-200 rounded-2xl shadow-2xl overflow-hidden z-50 animate-in fade-in zoom-in-95 duration-100 flex flex-col max-h-[calc(100dvh-5.5rem)] sm:max-h-[420px]">
                <div className="px-3.5 sm:px-4 py-3 bg-amber-50 border-b border-amber-200 flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertTriangle className="w-4 h-4 text-amber-600 animate-pulse shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-amber-950 truncate">
                        Missing Delivery Date Reminder
                      </div>
                      <div className="text-[10px] text-amber-800 leading-tight truncate">
                        Online Review Completed without a date
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10px] font-bold bg-amber-200 text-amber-950 px-2 py-0.5 rounded-full whitespace-nowrap">
                      {missingDeliveryApps.length} Pending
                    </span>
                    <button
                      type="button"
                      onClick={() => setReminderDropdownOpen(false)}
                      aria-label="Close reminder popover"
                      className="sm:hidden p-1 -mr-1 rounded-lg text-amber-900/70 hover:text-amber-950 hover:bg-amber-200/60 transition cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto overscroll-contain max-h-[52dvh] sm:max-h-72 divide-y divide-slate-100">
                  {missingDeliveryApps.map((app) => (
                    <div
                      key={app.id}
                      className="p-3 sm:p-3.5 hover:bg-amber-50/40 transition flex items-center justify-between gap-2.5"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <ClientAvatar
                          name={app.client_name || 'Client'}
                          photoUrl={app.client_photo_url}
                          size="sm"
                          allowPreview={true}
                          className="rounded-lg shadow-2xs ring-1 ring-slate-200 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 shrink-0">
                              {app.application_id}
                            </span>
                            <span className="font-bold text-xs text-slate-900 truncate">
                              {app.client_name || 'Client'}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 truncate mt-0.5">
                            {app.passport_number ? `Passport: ${app.passport_number} • ` : ''}
                            {app.visa_type_name || 'China Visa'}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setReminderDropdownOpen(false);
                          if (onOpenStatusModal) onOpenStatusModal(app.id);
                        }}
                        className="px-3 py-2 sm:px-2.5 sm:py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 shrink-0 transition cursor-pointer active:scale-95 whitespace-nowrap"
                      >
                        <Calendar className="w-3 h-3" />
                        <span>Set Date</span>
                      </button>
                    </div>
                  ))}
                </div>

                {onNavigateApplications && (
                  <div className="p-2.5 bg-slate-50 border-t border-slate-100 text-center shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setReminderDropdownOpen(false);
                        onNavigateApplications();
                      }}
                      className="w-full sm:w-auto py-1 sm:py-0.5 text-xs font-bold text-sky-700 hover:text-sky-900 hover:underline cursor-pointer"
                    >
                      View all in Applications →
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Scan Passport Action (Visible on Mobile & Desktop) */}
        {onOpenPassportScanner && (
          <button
            onClick={onOpenPassportScanner}
            className="flex items-center gap-1.5 px-2.5 sm:px-3 py-2 sm:py-1.5 bg-gradient-to-r from-slate-900 to-sky-950 hover:from-slate-800 hover:to-sky-900 text-sky-300 border border-sky-800/40 rounded-xl sm:rounded-lg text-xs font-semibold shadow-xs transition active:scale-95 cursor-pointer"
            title="Scan passport identity page with AI OCR"
          >
            <Sparkles className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span className="hidden md:inline">Scan Passport</span>
          </button>
        )}

        {/* New Client Action */}
        <button
          onClick={onOpenNewClient}
          className="flex items-center gap-1.5 px-2.5 sm:px-3 py-2 sm:py-1.5 bg-sky-700 hover:bg-sky-800 text-white rounded-xl sm:rounded-lg text-xs sm:text-sm font-semibold shadow-sm transition active:scale-95 cursor-pointer"
          title="Register New Client"
        >
          <Plus className="w-4 h-4 shrink-0" />
          <span className="hidden sm:inline">New Client</span>
        </button>

        {/* User Switcher / Profile */}
        <div className="relative" ref={userDropdownRef}>
          <button
            type="button"
            onClick={() => setUserDropdownOpen(!userDropdownOpen)}
            aria-expanded={userDropdownOpen}
            className="flex items-center gap-1.5 sm:gap-2 pl-1 sm:pl-2 pr-1.5 sm:pr-2.5 py-1 sm:py-1.5 rounded-xl sm:rounded-lg hover:bg-slate-100 transition border border-transparent hover:border-slate-200 cursor-pointer"
          >
            <div className="w-8 h-8 rounded-full bg-slate-900 text-white font-medium text-xs flex items-center justify-center shadow-inner shrink-0">
              {currentUser?.name.charAt(0) || 'U'}
            </div>
            <div className="hidden md:block text-left text-xs leading-tight">
              <div className="font-semibold text-slate-800 truncate max-w-[130px]">
                {currentUser?.name.split(' ')[0] || 'User'}
              </div>
              <div className="text-slate-500 flex items-center gap-1">
                {currentUser?.role === 'super_admin' ? (
                  <span className="text-sky-700 font-medium">Super Admin</span>
                ) : (
                  <span>Staff</span>
                )}
              </div>
            </div>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          </button>

          {userDropdownOpen && (
            <div
              className="fixed left-3 right-3 top-[4.25rem] w-auto sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-1 sm:w-64 max-w-[calc(100vw-1.5rem)] bg-white border border-slate-200 rounded-2xl shadow-xl p-2 z-50 animate-in fade-in zoom-in-95 duration-100"
              onMouseLeave={() => setUserDropdownOpen(false)}
            >
              <div className="px-3 py-2.5 border-b border-slate-100">
                <div className="text-[10px] text-slate-400 uppercase font-bold tracking-wider">Signed in as</div>
                <div className="text-sm font-bold text-slate-900 truncate mt-0.5">{currentUser?.name}</div>
                <div className="text-xs text-slate-500 font-mono truncate">{currentUser?.email}</div>
                <div className="mt-2">
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                      currentUser?.role === 'super_admin'
                        ? 'bg-sky-100 text-sky-800'
                        : currentUser?.role === 'admin'
                        ? 'bg-indigo-100 text-indigo-800'
                        : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    <Shield className="w-2.5 h-2.5" />
                    {currentUser?.role === 'super_admin'
                      ? 'SUPER ADMIN (Full Control)'
                      : currentUser?.role === 'admin'
                      ? 'ADMINISTRATOR'
                      : 'STAFF / VISA DESK'}
                  </span>
                </div>
              </div>

              <div className="py-1 space-y-0.5">
                {onOpenChangePassword && (
                  <button
                    type="button"
                    onClick={() => {
                      setUserDropdownOpen(false);
                      onOpenChangePassword();
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2 transition cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5 text-slate-400" />
                    <span>Change Password</span>
                  </button>
                )}

                {onOpenTrustedDevices && (
                  <button
                    type="button"
                    onClick={() => {
                      setUserDropdownOpen(false);
                      onOpenTrustedDevices();
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2 transition cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                    <span>Trusted Devices</span>
                  </button>
                )}

                <a
                  href="https://sn-travelsagency.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full text-left px-3 py-2 rounded-xl text-xs text-slate-600 hover:bg-slate-50 flex items-center justify-between transition"
                >
                  <span className="flex items-center gap-2">
                    <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
                    <span>Agency Website</span>
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">sn-travelsagency.com</span>
                </a>
              </div>

              <div className="pt-1.5 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setUserDropdownOpen(false);
                    onLogout();
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center justify-between transition cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <LogOut className="w-3.5 h-3.5 text-rose-500" />
                    <span>Sign Out</span>
                  </span>
                  <span className="text-[10px] text-rose-400 font-normal">End Session</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
