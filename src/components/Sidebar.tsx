import React, { useState, useEffect } from 'react';
import {
  LayoutDashboard,
  Users,
  FileCheck2,
  CalendarDays,
  CheckSquare,
  Settings,
  Globe,
  ExternalLink,
  Shield,
  X,
  Building2,
  MessageSquarePlus,
  Receipt,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { UserRole } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

export type NavTab = 'dashboard' | 'clients' | 'applications' | 'hotels' | 'followups' | 'invoices' | 'calendar' | 'tasks' | 'public-website' | 'settings' | '404';

interface SidebarProps {
  currentTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  userRole?: UserRole;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenMobile?: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  todayTasksCount?: number;
  attentionAppsCount?: number;
  activeHotelsCount?: number;
  dueFollowUpsCount?: number;
}

interface TooltipState {
  label: string;
  badge?: number;
  badgeColor?: string;
  top: number;
  left: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentTab,
  onSelectTab,
  userRole,
  mobileOpen,
  onCloseMobile,
  onOpenMobile,
  collapsed = false,
  onToggleCollapse,
  todayTasksCount = 0,
  attentionAppsCount = 0,
  activeHotelsCount = 0,
  dueFollowUpsCount = 0,
}) => {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const canManagePublicWebsite = userRole === 'super_admin' || userRole === 'admin';
  const moreBadgesCount = dueFollowUpsCount + todayTasksCount;
  const isMoreTabActive = ['followups', 'invoices', 'tasks', 'public-website', 'settings'].includes(currentTab);

  // Clear floating tooltip whenever collapsed state changes
  useEffect(() => {
    setTooltip(null);
  }, [collapsed]);

  const showTooltip = (
    e: React.MouseEvent<HTMLElement> | React.FocusEvent<HTMLElement>,
    label: string,
    badge?: number,
    badgeColor?: string
  ) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setTooltip({
      label,
      badge,
      badgeColor,
      top: rect.top + rect.height / 2,
      left: rect.right + 12,
    });
  };

  const hideTooltip = () => setTooltip(null);

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: number; badgeColor?: string }> = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      icon: <LayoutDashboard className="w-5 h-5" />,
    },
    {
      id: 'clients',
      label: 'Clients',
      icon: <Users className="w-5 h-5" />,
    },
    {
      id: 'applications',
      label: 'Applications',
      icon: <FileCheck2 className="w-5 h-5" />,
      badge: attentionAppsCount > 0 ? attentionAppsCount : undefined,
      badgeColor: 'bg-amber-100 text-amber-800',
    },
    {
      id: 'hotels',
      label: 'Hotels',
      icon: <Building2 className="w-5 h-5" />,
      badge: activeHotelsCount > 0 ? activeHotelsCount : undefined,
      badgeColor: 'bg-teal-100 text-teal-800',
    },
    {
      id: 'followups',
      label: 'Follow-ups',
      icon: <MessageSquarePlus className="w-5 h-5" />,
      badge: dueFollowUpsCount > 0 ? dueFollowUpsCount : undefined,
      badgeColor: 'bg-emerald-100 text-emerald-800',
    },
    {
      id: 'invoices',
      label: 'Invoices',
      icon: <Receipt className="w-5 h-5" />,
    },
    {
      id: 'calendar',
      label: 'Calendar',
      icon: <CalendarDays className="w-5 h-5" />,
    },
    {
      id: 'tasks',
      label: 'Tasks',
      icon: <CheckSquare className="w-5 h-5" />,
      badge: todayTasksCount > 0 ? todayTasksCount : undefined,
      badgeColor: 'bg-sky-100 text-sky-800',
    },
    ...(canManagePublicWebsite
      ? [
          {
            id: 'public-website' as NavTab,
            label: 'Public Website',
            icon: <Globe className="w-5 h-5" />,
          },
        ]
      : []),
    {
      id: 'settings',
      label: 'Settings',
      icon: <Settings className="w-5 h-5" />,
    },
  ];

  const mobileBottomItems: Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: number }> = [
    {
      id: 'dashboard',
      label: 'Home',
      icon: <LayoutDashboard className="w-5 h-5" />,
    },
    {
      id: 'clients',
      label: 'Clients',
      icon: <Users className="w-5 h-5" />,
    },
    {
      id: 'applications',
      label: 'Visas',
      icon: <FileCheck2 className="w-5 h-5" />,
      badge: attentionAppsCount > 0 ? attentionAppsCount : undefined,
    },
    {
      id: 'hotels',
      label: 'Hotels',
      icon: <Building2 className="w-5 h-5" />,
      badge: activeHotelsCount > 0 ? activeHotelsCount : undefined,
    },
    {
      id: 'calendar',
      label: 'Calendar',
      icon: <CalendarDays className="w-5 h-5" />,
      badge: todayTasksCount > 0 ? todayTasksCount : undefined,
    },
  ];

  const renderSidebarContent = (isMinimized: boolean) => (
    <div className="flex flex-col h-full bg-slate-900 text-slate-100 border-r border-slate-800 overflow-hidden">
      {/* Top Branding Section */}
      <div
        className={`border-b border-slate-800/90 bg-slate-900/95 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isMinimized
            ? 'px-2.5 py-3.5 flex flex-col items-center gap-2.5'
            : 'px-4 py-4 flex items-center justify-between gap-2'
        }`}
      >
        <div
          className={`flex items-center min-w-0 transition-all duration-300 ${
            isMinimized ? 'gap-0 justify-center' : 'gap-2.5 flex-1'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              if (isMinimized && onToggleCollapse) {
                onToggleCollapse();
              } else {
                onSelectTab('dashboard');
                onCloseMobile();
              }
            }}
            onMouseEnter={(e) => {
              if (isMinimized) showTooltip(e, 'SN Travels Agency — Expand');
            }}
            onMouseLeave={hideTooltip}
            className="w-9 h-9 rounded-xl bg-white p-1 flex items-center justify-center shadow-md shadow-sky-950/50 overflow-hidden shrink-0 cursor-pointer hover:ring-2 hover:ring-sky-400/70 transition-all duration-200 active:scale-95"
            aria-label={isMinimized ? 'Expand sidebar' : 'SN Travels Agency Dashboard'}
          >
            <img
              src="https://lh3.googleusercontent.com/d/1wJCY1RJCq0hASsYGGRnScbXDOW9YdPsM"
              alt="SN Travels Agency Logo"
              className="w-full h-full object-contain"
              referrerPolicy="no-referrer"
            />
          </button>
          <div
            className={`min-w-0 overflow-hidden whitespace-nowrap transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              isMinimized ? 'max-w-0 opacity-0 pointer-events-none' : 'max-w-[155px] opacity-100'
            }`}
          >
            <h1 className="font-bold text-[15px] tracking-tight text-white leading-tight truncate">
              SN Travels Agency
            </h1>
            <p className="text-[11px] text-sky-400 font-medium truncate">China Visa Management</p>
          </div>
        </div>

        {/* Desktop Minimize / Expand Toggle Button (inside top branding div) */}
        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            onMouseEnter={(e) => {
              if (isMinimized) showTooltip(e, 'Expand sidebar (Ctrl+B)');
            }}
            onMouseLeave={hideTooltip}
            onFocus={(e) => {
              if (isMinimized) showTooltip(e, 'Expand sidebar (Ctrl+B)');
            }}
            onBlur={hideTooltip}
            title={isMinimized ? 'Expand sidebar (Ctrl+B)' : 'Minimize sidebar (Ctrl+B)'}
            aria-label={isMinimized ? 'Expand sidebar' : 'Minimize sidebar'}
            aria-expanded={!isMinimized}
            className={`hidden lg:flex items-center justify-center rounded-lg bg-slate-800/75 hover:bg-sky-600/20 text-slate-300 hover:text-sky-300 border border-slate-700/75 hover:border-sky-500/50 shadow-xs transition-all duration-200 active:scale-95 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
              isMinimized ? 'w-10 h-8 hover:scale-105' : 'w-8 h-8'
            }`}
          >
            {isMinimized ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        )}

        {/* Mobile close button */}
        {!isMinimized && (
          <button
            onClick={onCloseMobile}
            className="lg:hidden p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 shrink-0"
            aria-label="Close sidebar"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Navigation Links */}
      <nav
        className={`flex-1 py-4 space-y-1 overflow-y-auto overflow-x-hidden no-scrollbar transition-all duration-300 ${
          isMinimized ? 'px-2.5' : 'px-3'
        }`}
        onScroll={hideTooltip}
      >
        <div
          className={`transition-all duration-300 ${
            isMinimized ? 'px-0 pb-2.5 flex justify-center' : 'px-3 pb-2'
          }`}
        >
          {isMinimized ? (
            <span className="block w-6 h-px bg-slate-700/80 rounded-full" />
          ) : (
            <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-400 whitespace-nowrap">
              Navigation
            </span>
          )}
        </div>

        {navItems.map((item) => {
          const isActive = currentTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectTab(item.id);
                onCloseMobile();
              }}
              onMouseEnter={(e) => {
                if (isMinimized) showTooltip(e, item.label, item.badge, item.badgeColor);
              }}
              onMouseLeave={hideTooltip}
              onFocus={(e) => {
                if (isMinimized) showTooltip(e, item.label, item.badge, item.badgeColor);
              }}
              onBlur={hideTooltip}
              aria-label={item.label}
              className={`w-full relative flex items-center rounded-xl text-sm font-medium text-left transition-all duration-200 group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 active:scale-[0.97] ${
                isMinimized ? 'justify-center px-0 py-2.5 h-11' : 'justify-between px-3 py-2.5'
              } ${
                isActive
                  ? isMinimized
                    ? 'bg-sky-600/95 text-white shadow-md shadow-sky-500/25 ring-1 ring-sky-400/40 font-semibold'
                    : 'bg-sky-600/90 text-white shadow-sm shadow-sky-950/40 font-semibold'
                  : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
              }`}
            >
              {isActive && !isMinimized && (
                <span className="absolute left-1 top-2.5 bottom-2.5 w-1 bg-sky-300 rounded-full" />
              )}
              {isActive && isMinimized && (
                <span className="absolute left-0.5 top-2.5 bottom-2.5 w-1 bg-sky-300 rounded-full" />
              )}

              <div
                className={`flex items-center min-w-0 text-left transition-all duration-300 ${
                  isMinimized ? 'justify-center pl-0 gap-0' : 'gap-3 pl-1.5'
                }`}
              >
                <span
                  className={`relative shrink-0 transition-transform duration-200 ${
                    isMinimized ? 'group-hover:scale-110' : ''
                  } ${isActive ? 'text-white' : 'text-slate-400 group-hover:text-slate-100 transition-colors'}`}
                >
                  {item.icon}
                  {isMinimized && item.badge !== undefined && (
                    <span
                      className={`absolute -top-1.5 -right-2 min-w-[17px] h-[17px] px-1 rounded-full text-[9px] font-extrabold flex items-center justify-center ring-2 ring-slate-900 shadow-xs ${
                        isActive ? 'bg-white text-sky-700' : item.badgeColor || 'bg-amber-400 text-slate-950'
                      }`}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </span>
                <span
                  className={`tracking-tight truncate whitespace-nowrap transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    isMinimized ? 'max-w-0 opacity-0 overflow-hidden' : 'max-w-[140px] opacity-100'
                  }`}
                >
                  {item.label}
                </span>
              </div>

              {!isMinimized && item.badge !== undefined && (
                <span
                  className={`text-[11px] font-bold px-2 py-0.5 rounded-full shadow-2xs transition-transform group-hover:scale-105 shrink-0 ${
                    isActive ? 'bg-white/20 text-white' : item.badgeColor
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Brand / Website info */}
      <div
        className={`border-t border-slate-800 bg-slate-950/40 transition-all duration-300 ${
          isMinimized ? 'p-2.5 flex flex-col items-center gap-2' : 'p-4'
        }`}
      >
        {isMinimized ? (
          <>
            {userRole === 'super_admin' && (
              <div
                onMouseEnter={(e) => showTooltip(e, 'Super Admin Access')}
                onMouseLeave={hideTooltip}
                className="w-10 h-10 rounded-xl bg-sky-950/80 text-sky-400 border border-sky-800/80 flex items-center justify-center shadow-xs"
                aria-label="Super Admin"
              >
                <Shield className="w-4 h-4" />
              </div>
            )}
            <a
              href="https://sn-travelsagency.com"
              target="_blank"
              rel="noopener noreferrer"
              onMouseEnter={(e) => showTooltip(e, 'sn-travelsagency.com')}
              onMouseLeave={hideTooltip}
              className="w-10 h-10 rounded-xl bg-slate-800/60 hover:bg-slate-800 text-slate-300 hover:text-sky-300 flex items-center justify-center transition-all duration-200 hover:scale-105 active:scale-95"
              aria-label="Open Official Portal sn-travelsagency.com"
            >
              <Globe className="w-4 h-4" />
            </a>
          </>
        ) : (
          <>
            <PWAInstallButton variant="sidebar" />
            <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <Globe className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                Official Portal
              </span>
              {userRole === 'super_admin' && (
                <span className="flex items-center gap-1 text-[10px] bg-sky-950 text-sky-400 border border-sky-800 px-1.5 py-0.5 rounded whitespace-nowrap">
                  <Shield className="w-2.5 h-2.5 shrink-0" /> Super Admin
                </span>
              )}
            </div>
            <a
              href="https://sn-travelsagency.com"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-slate-300 hover:text-sky-300 font-medium flex items-center justify-between p-2 rounded-lg bg-slate-800/50 hover:bg-slate-800 transition"
            >
              <span className="truncate">sn-travelsagency.com</span>
              <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </a>
            <div className="mt-2 text-[10px] text-slate-400 text-center whitespace-nowrap">
              Internal Office Tool • v2.4 (MySQL Edition)
            </div>
          </>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Persistent Collapsible Sidebar */}
      <aside
        className={`hidden lg:block h-screen sticky top-0 shrink-0 z-40 transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          collapsed ? 'w-[76px]' : 'w-64'
        }`}
      >
        {renderSidebarContent(collapsed)}
      </aside>

      {/* Fixed Floating Tooltip for Minimized Sidebar Icons */}
      {collapsed && tooltip && (
        <div
          role="tooltip"
          style={{
            top: `${tooltip.top}px`,
            left: `${tooltip.left}px`,
          }}
          className="hidden lg:flex fixed -translate-y-1/2 z-[60] pointer-events-none items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-900/95 text-white border border-slate-700/80 shadow-xl shadow-slate-950/40 backdrop-blur-md text-xs font-semibold whitespace-nowrap animate-in fade-in slide-in-from-left-1 duration-150"
        >
          <span className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rotate-45 bg-slate-900 border-l border-b border-slate-700/80" />
          <span className="relative z-10">{tooltip.label}</span>
          {tooltip.badge !== undefined && (
            <span
              className={`relative z-10 text-[10px] font-bold px-1.5 py-0.2 rounded-full ${
                tooltip.badgeColor || 'bg-sky-500 text-white'
              }`}
            >
              {tooltip.badge}
            </span>
          )}
        </div>
      )}

      {/* Mobile Drawer Overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs transition-opacity"
            onClick={onCloseMobile}
          />
          <div className="fixed inset-y-0 left-0 w-72 max-w-[85vw] shadow-2xl z-50">
            {renderSidebarContent(false)}
          </div>
        </div>
      )}

      {/* Mobile Sticky Bottom Navigation Bar */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200/90 shadow-[0_-4px_16px_rgba(15,23,42,0.06)] px-1 py-1"
      >
        <div className="grid grid-cols-6 gap-0.5 max-w-md mx-auto">
          {mobileBottomItems.map((item) => {
            const isActive = currentTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectTab(item.id);
                  onCloseMobile();
                }}
                className={`relative flex flex-col items-center justify-center py-1.5 px-1 rounded-xl transition active:scale-95 cursor-pointer ${
                  isActive
                    ? 'text-sky-700 bg-sky-50/90 font-bold'
                    : 'text-slate-500 hover:text-slate-900 hover:bg-slate-50 font-medium'
                }`}
              >
                <div className="relative">
                  {item.icon}
                  {item.badge !== undefined && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-white text-[9px] font-bold flex items-center justify-center shadow-2xs">
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </div>
                <span className="text-[10px] leading-tight mt-1 truncate max-w-full">
                  {item.label}
                </span>
              </button>
            );
          })}

          {/* More Menu Drawer Trigger */}
          <button
            type="button"
            onClick={() => {
              if (mobileOpen) {
                onCloseMobile();
              } else if (onOpenMobile) {
                onOpenMobile();
              }
            }}
            className={`relative flex flex-col items-center justify-center py-1.5 px-1 rounded-xl transition active:scale-95 cursor-pointer ${
              mobileOpen || isMoreTabActive
                ? 'text-sky-700 bg-sky-50/90 font-bold'
                : 'text-slate-500 hover:text-slate-900 hover:bg-slate-50 font-medium'
            }`}
          >
            <div className="relative">
              <MoreHorizontal className="w-5 h-5" />
              {moreBadgesCount > 0 && (
                <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-emerald-600 text-white text-[9px] font-bold flex items-center justify-center shadow-2xs">
                  {moreBadgesCount > 99 ? '99+' : moreBadgesCount}
                </span>
              )}
            </div>
            <span className="text-[10px] leading-tight mt-1 truncate max-w-full">
              More
            </span>
          </button>
        </div>
      </nav>
    </>
  );
};
