import React, { useState, useEffect, useRef } from 'react';
import {
  ArrowLeft,
  FolderOpen,
  Plus,
  Edit2,
  Trash2,
  Calendar,
  CheckSquare,
  MessageSquare,
  Clock,
  ExternalLink,
  Loader2,
  Send,
  User,
  MapPin,
  Briefcase,
  Phone,
  Mail,
  AlertCircle,
  AlertTriangle,
  Sparkles,
  Image as ImageIcon,
  CheckCircle2,
  Eye,
  Upload,
  Building2,
  BedDouble,
  MessageSquarePlus,
  MessageCircle,
  Receipt,
  DollarSign,
  Printer,
  X,
  ArrowRightLeft,
  ArrowRight,
  Users,
  FileText,
  Activity,
} from 'lucide-react';
import { api } from '../services/api';
import { ClientProfileDetails, ApplicationStatus, Country, HotelBooking, FollowUp, Invoice, Task, User as UserType } from '../types';
import { STATUS_CONFIG, getPriorityBadge } from '../utils/status';
import { stripFlightScheduleTags } from '../utils/flightSchedule';
import { CountrySelectSearch } from '../components/CountrySelectSearch';
import { ClientAvatar } from '../components/ClientAvatar';
import { ConfirmDeleteModal } from '../components/ConfirmDeleteModal';
import { getGoogleDriveDirectImageUrl, isGoogleDriveLink } from '../utils/image';
import { NewHotelBookingModal } from '../components/NewHotelBookingModal';
import { HotelBookingDetailModal } from '../components/HotelBookingDetailModal';
import { CreateFollowUpModal } from '../components/CreateFollowUpModal';
import { CreateInvoiceModal } from '../components/CreateInvoiceModal';
import { InvoiceDetailModal } from '../components/InvoiceDetailModal';
import { ClientEmailTextPanel } from '../components/ClientEmailTextPanel';
import { Hotel } from '../types';
import {
  getBookingPriceString,
  parseHotelPriceInput,
  getBookingStaySegments,
  getBookingGuests,
  calculateStayNights,
} from '../utils/hotelPrice';

interface ClientProfileViewProps {
  clientId: number;
  refreshTrigger?: number;
  onBack: () => void;
  onOpenNewApplication: (clientId: number, clientName: string) => void;
  onOpenNewTask: (clientId: number, clientName: string) => void;
  onOpenStatusModal: (applicationId: number) => void;
  onToggleTask?: (taskId: number, fallbackTask?: Task) => void;
  onClientDeleted: () => void;
  onOpenBookHotel?: (clientId: number, clientName: string) => void;
  onOpenNewFollowUp?: (clientId: number, clientName: string) => void;
  onRefreshData?: () => void;
  users?: UserType[];
}

export const ClientProfileView: React.FC<ClientProfileViewProps> = ({
  clientId,
  refreshTrigger,
  onBack,
  onOpenNewApplication,
  onOpenNewTask,
  onOpenStatusModal,
  onToggleTask,
  onClientDeleted,
  onOpenBookHotel,
  onOpenNewFollowUp,
  onRefreshData,
  users,
}) => {
  const [client, setClient] = useState<ClientProfileDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'overview' | 'applications' | 'hotels' | 'tasks' | 'followups' | 'invoices' | 'comments' | 'activity'>('overview');
  const [overviewActivityFilter, setOverviewActivityFilter] = useState<'all' | 'visa' | 'hotel' | 'task' | 'followup'>('all');
  const [showCompletedInOverview, setShowCompletedInOverview] = useState(false);
  const [usersList, setUsersList] = useState<UserType[]>(users || []);
  const [commentMessage, setCommentMessage] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [editingCommentText, setEditingCommentText] = useState('');
  const [savingCommentEdit, setSavingCommentEdit] = useState(false);
  const [commentActionError, setCommentActionError] = useState<string | null>(null);
  const [commentToDelete, setCommentToDelete] = useState<{ id: number; message: string } | null>(null);
  const [deletingComment, setDeletingComment] = useState(false);
  const [editingClient, setEditingClient] = useState(false);
  const [editFormData, setEditFormData] = useState<any>({});
  const [savingEdit, setSavingEdit] = useState(false);
  const [countries, setCountries] = useState<Country[]>([]);
  const [hotelsList, setHotelsList] = useState<Hotel[]>([]);
  const [bookingModalOpen, setBookingModalOpen] = useState(false);
  const [selectedBookingForDetail, setSelectedBookingForDetail] = useState<HotelBooking | null>(null);
  const [bookingDetailModalOpen, setBookingDetailModalOpen] = useState(false);
  const [openChangeHotelInProfile, setOpenChangeHotelInProfile] = useState(false);
  const [followUpModalOpen, setFollowUpModalOpen] = useState(false);
  const [createInvoiceModalOpen, setCreateInvoiceModalOpen] = useState(false);
  const [detailInvoiceModalOpen, setDetailInvoiceModalOpen] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [invoiceToEdit, setInvoiceToEdit] = useState<Invoice | null>(null);
  const [invoiceToDelete, setInvoiceToDelete] = useState<Invoice | null>(null);
  const [deleteInvoiceModalOpen, setDeleteInvoiceModalOpen] = useState(false);
  const [deletingInvoice, setDeletingInvoice] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletingClient, setDeletingClient] = useState(false);
  const [appToDelete, setAppToDelete] = useState<{ id: number; application_id: string } | null>(null);
  const [deletingApp, setDeletingApp] = useState(false);
  const [followUpToDelete, setFollowUpToDelete] = useState<FollowUp | null>(null);
  const [deletingFollowUp, setDeletingFollowUp] = useState(false);
  const [profileScanLoading, setProfileScanLoading] = useState(false);
  const [profileScanMsg, setProfileScanMsg] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const profilePassportInputRef = useRef<HTMLInputElement | null>(null);

  // Serial Number / Client ID editing state
  const [isEditingClientId, setIsEditingClientId] = useState(false);
  const [tempClientId, setTempClientId] = useState('');
  const [savingClientId, setSavingClientId] = useState(false);

  // Refs to prevent background SSE refreshes from overwriting active unsaved edits
  const editingClientRef = useRef(editingClient);
  const isEditingClientIdRef = useRef(isEditingClientId);
  useEffect(() => {
    editingClientRef.current = editingClient;
  }, [editingClient]);
  useEffect(() => {
    isEditingClientIdRef.current = isEditingClientId;
  }, [isEditingClientId]);

  const handleSaveClientId = async () => {
    if (!client || !tempClientId.trim()) return;
    setSavingClientId(true);
    setProfileError(null);
    try {
      await api.updateClient(client.id, { client_id: tempClientId.trim() });
      isEditingClientIdRef.current = false;
      setIsEditingClientId(false);
      fetchClientData(true);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      setProfileError('Failed to update serial number: ' + (err.message || 'Unknown error'));
    } finally {
      setSavingClientId(false);
    }
  };

  const handleProfilePassportScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProfileScanLoading(true);
    setProfileScanMsg('Scanning passport on local device browser...');
    setProfileError(null);
    try {
      const reader = new FileReader();
      reader.onload = async (evt) => {
        const dataUrl = evt.target?.result as string;
        try {
          const scanned = await api.scanPassport(dataUrl, file.type, 'auto', (msg) => {
            setProfileScanMsg(msg);
          });
          setEditFormData((prev: any) => ({
            ...prev,
            full_name: scanned.fullName || prev.full_name,
            passport_number: scanned.passportNumber || prev.passport_number,
            country: scanned.country || prev.country,
            date_of_birth: scanned.dateOfBirth || prev.date_of_birth,
            photo_url: dataUrl || prev.photo_url,
          }));
          setProfileScanMsg(`Updated from passport: ${scanned.fullName} (${scanned.passportNumber})`);
          setTimeout(() => setProfileScanMsg(null), 5000);
        } catch (err: any) {
          setProfileScanMsg('Passport scan failed: ' + err.message);
        } finally {
          setProfileScanLoading(false);
        }
      };
      reader.readAsDataURL(file);
    } catch (e: any) {
      setProfileScanLoading(false);
    }
  };

  const fetchClientData = async (silent: boolean = false) => {
    try {
      if (!silent && !client) {
        setLoading(true);
      }
      const [data, ctrs, htls, usrs] = await Promise.all([
        api.getClientById(clientId),
        api.getCountries(true).catch(() => []),
        api.getHotels(false).catch(() => []),
        usersList.length > 0 ? Promise.resolve(usersList) : api.getUsers().catch(() => []),
      ]);
      setClient(data);
      setSelectedBookingForDetail((prev) =>
        prev && data.hotel_bookings ? data.hotel_bookings.find((b) => b.id === prev.id) || prev : prev
      );
      setCountries(ctrs);
      setHotelsList(htls);
      if (Array.isArray(usrs) && usrs.length > 0) setUsersList(usrs);
      if (!isEditingClientIdRef.current) {
        setTempClientId(data.client_id || '');
      }
      if (!editingClientRef.current) {
        setEditFormData({
          client_id: data.client_id || '',
          full_name: data.full_name,
          passport_number: data.passport_number,
          country: data.country,
          phone: data.phone || '',
          whatsapp: data.whatsapp || '',
          email: data.email || '',
          date_of_birth: data.date_of_birth ? String(data.date_of_birth).slice(0, 10) : '',
          address: data.address || '',
          occupation: data.occupation || '',
          notes: data.notes || '',
          google_drive_url: data.google_drive_url || '',
          photo_url: data.photo_url || '',
        });
      }
    } catch (err) {
      console.error('Failed to load client profile', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchClientData(false);
  }, [clientId]);

  useEffect(() => {
    if (refreshTrigger && refreshTrigger > 0) {
      fetchClientData(true);
    }
  }, [refreshTrigger]);

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentMessage.trim() || !client) return;

    setSubmittingComment(true);
    setCommentActionError(null);
    try {
      await api.addComment(client.id, commentMessage.trim());
      setCommentMessage('');
      fetchClientData(true);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      console.error('Failed to add comment', err);
      setCommentActionError(err?.message || 'Failed to add note.');
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleStartEditComment = (comm: { id: number; message: string }) => {
    setCommentActionError(null);
    setEditingCommentId(comm.id);
    setEditingCommentText(comm.message);
  };

  const handleCancelEditComment = () => {
    setEditingCommentId(null);
    setEditingCommentText('');
    setCommentActionError(null);
  };

  const handleSaveCommentEdit = async (commentId: number) => {
    const trimmed = editingCommentText.trim();
    if (!trimmed) {
      setCommentActionError('Note cannot be empty.');
      return;
    }

    setSavingCommentEdit(true);
    setCommentActionError(null);
    try {
      const updated = await api.updateComment(commentId, trimmed);
      setClient((prev) =>
        prev
          ? {
              ...prev,
              comments: prev.comments.map((c) =>
                c.id === commentId ? { ...c, message: updated.message } : c
              ),
            }
          : prev
      );
      setEditingCommentId(null);
      setEditingCommentText('');
      fetchClientData(true);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      console.error('Failed to update comment', err);
      setCommentActionError(err?.message || 'Failed to update note.');
    } finally {
      setSavingCommentEdit(false);
    }
  };

  const handleConfirmDeleteComment = async () => {
    if (!commentToDelete) return;
    setDeletingComment(true);
    setCommentActionError(null);
    try {
      const targetId = commentToDelete.id;
      await api.deleteComment(targetId);
      setClient((prev) =>
        prev
          ? {
              ...prev,
              comments: prev.comments.filter((c) => c.id !== targetId),
            }
          : prev
      );
      if (editingCommentId === targetId) {
        setEditingCommentId(null);
        setEditingCommentText('');
      }
      setCommentToDelete(null);
      fetchClientData(true);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      console.error('Failed to delete comment', err);
      setCommentActionError(err?.message || 'Failed to delete note.');
    } finally {
      setDeletingComment(false);
    }
  };

  const handleToggleTask = async (taskId: number) => {
    const targetTask = client?.tasks.find((t) => t.id === taskId);
    if (onToggleTask) {
      const linkedApp =
        (targetTask?.application_id
          ? client?.applications.find((a) => a.id === targetTask.application_id)
          : undefined) ||
        client?.applications.find(
          (a) => a.status === 'Pending Collection' || Boolean(a.delivery_date) || a.status !== 'Returned'
        ) ||
        client?.applications[0];

      await onToggleTask(
        taskId,
        targetTask
          ? {
              ...targetTask,
              client_id: targetTask.client_id || client?.id,
              client_name: targetTask.client_name || client?.full_name,
              application_id: targetTask.application_id || linkedApp?.id || null,
              application_code: targetTask.application_code || linkedApp?.application_id,
            }
          : undefined
      );
      return;
    }

    try {
      await api.toggleTaskStatus(taskId);
      fetchClientData(true);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      console.error('Failed to toggle task', err);
      setProfileError(err?.message || 'Failed to update task status. Please try again.');
    }
  };

  const handleToggleFollowUp = async (followUp: FollowUp) => {
    try {
      const newStatus = followUp.status === 'Completed' ? 'Pending' : 'Completed';
      await api.updateFollowUp(followUp.id, {
        status: newStatus,
        completed_at: newStatus === 'Completed' ? new Date().toISOString() : null,
      });
      fetchClientData(true);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      console.error('Failed to toggle follow-up status', err);
      setProfileError(err?.message || 'Failed to update follow-up status. Please try again.');
    }
  };

  const handleDeleteFollowUp = async () => {
    if (!followUpToDelete) return;
    setDeletingFollowUp(true);
    try {
      await api.deleteFollowUp(followUpToDelete.id);
      setFollowUpToDelete(null);
      fetchClientData(true);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      console.error('Failed to delete follow-up', err);
      setProfileError(err.message || 'Failed to delete follow-up reminder');
    } finally {
      setDeletingFollowUp(false);
    }
  };

  const handleDeleteInvoice = async () => {
    if (!invoiceToDelete) return;
    setDeletingInvoice(true);
    try {
      await api.deleteInvoice(invoiceToDelete.id);
      fetchClientData(true);
      if (onRefreshData) onRefreshData();
      setDeleteInvoiceModalOpen(false);
      setInvoiceToDelete(null);
    } catch (err: any) {
      console.error('Failed to delete invoice', err);
      setProfileError(err?.message || 'Failed to delete invoice. Please try again.');
    } finally {
      setDeletingInvoice(false);
    }
  };

  const getWhatsAppLink = (phone?: string | null, messageText?: string | null) => {
    if (!phone) return null;
    let clean = phone.replace(/[^\d+]/g, '');
    if (clean.startsWith('+')) clean = clean.substring(1);
    if (!clean) return null;
    const msg = messageText ? encodeURIComponent(messageText) : '';
    return `https://wa.me/${clean}${msg ? `?text=${msg}` : ''}`;
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      setProfileError('Photo file is too large. Please select an image under 8MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = (evt) => {
      if (evt.target?.result) {
        setEditFormData({ ...editFormData, photo_url: evt.target.result as string });
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client) return;
    setSavingEdit(true);
    setProfileError(null);
    try {
      await api.updateClient(client.id, editFormData);
      editingClientRef.current = false;
      setEditingClient(false);
      fetchClientData(true);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      console.error('Failed to save client update', err);
      setProfileError('Failed to save client update: ' + (err.message || 'Unknown error'));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteClient = async () => {
    if (!client) return;
    setDeletingClient(true);
    setProfileError(null);
    try {
      await api.deleteClient(client.id);
      setDeleteConfirmOpen(false);
      onClientDeleted();
    } catch (err: any) {
      console.error('Failed to delete client', err);
      setProfileError(err.message || 'Failed to delete client record');
    } finally {
      setDeletingClient(false);
    }
  };

  const handleDeleteApplication = async () => {
    if (!appToDelete) return;
    setDeletingApp(true);
    setProfileError(null);
    try {
      await api.deleteApplication(appToDelete.id);
      setAppToDelete(null);
      fetchClientData(true);
      if (onRefreshData) onRefreshData();
    } catch (err: any) {
      console.error('Failed to delete application', err);
      setProfileError(err.message || 'Failed to delete application');
    } finally {
      setDeletingApp(false);
    }
  };

  if (loading && !client) {
    return (
      <div className="p-8 space-y-6 max-w-7xl mx-auto animate-pulse">
        <div className="h-6 bg-slate-200 rounded w-24"></div>
        <div className="h-32 bg-slate-200 rounded-2xl"></div>
        <div className="h-64 bg-slate-200 rounded-2xl"></div>
      </div>
    );
  }

  if (!client) {
    return (
      <div className="p-8 sm:p-12 max-w-xl mx-auto text-center space-y-5 animate-in fade-in duration-150">
        <div className="w-20 h-20 rounded-3xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center mx-auto shadow-inner">
          <User className="w-10 h-10" />
        </div>
        <div className="space-y-1.5">
          <div className="text-[11px] font-bold text-amber-700 uppercase tracking-wider">404 • Not Found</div>
          <h2 className="text-xl font-bold text-slate-900">Client Record Not Found</h2>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            The requested client profile (ID #{clientId}) does not exist in the database or may have been deleted.
          </p>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-4 py-2 bg-sky-700 hover:bg-sky-800 text-white rounded-xl text-xs font-bold transition shadow-xs cursor-pointer active:scale-95"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Return to Clients Directory</span>
        </button>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Back button */}
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 transition"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Back to Clients Directory</span>
      </button>

      {profileError && (
        <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center justify-between">
          <span>{profileError}</span>
          <button onClick={() => setProfileError(null)} className="font-bold underline ml-2">Dismiss</button>
        </div>
      )}

      {/* Main Header Card */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="relative group">
              <ClientAvatar
                name={client.full_name}
                photoUrl={client.photo_url}
                size="xl"
                allowPreview={true}
                className="shadow-md ring-2 ring-slate-100"
              />
              {client.photo_url ? (
                <span className="absolute -bottom-1 -right-1 bg-sky-700 text-white p-1 rounded-full text-[9px] shadow-xs" title="Click to view full photo">
                  <Eye className="w-3 h-3" />
                </span>
              ) : null}
            </div>
            <div>
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                  {client.full_name}
                </h1>
                {isEditingClientId ? (
                  <div className="inline-flex items-center gap-1.5 bg-sky-50 p-1 rounded-lg border border-sky-300 shadow-2xs">
                    <input
                      type="text"
                      value={tempClientId}
                      onChange={(e) => setTempClientId(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSaveClientId();
                        } else if (e.key === 'Escape') {
                          setTempClientId(client.client_id);
                          setIsEditingClientId(false);
                        }
                      }}
                      placeholder="e.g. CL-000001"
                      className="px-2 py-0.5 text-xs font-mono font-bold bg-white text-slate-900 border border-sky-300 rounded focus:outline-none focus:ring-2 focus:ring-sky-500 w-32"
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={handleSaveClientId}
                      disabled={savingClientId || !tempClientId.trim()}
                      className="px-2 py-1 bg-sky-700 hover:bg-sky-800 text-white rounded text-xs font-semibold transition flex items-center gap-1 shadow-2xs cursor-pointer"
                      title="Save Serial Number"
                    >
                      {savingClientId ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
                      <span className="text-[10px]">Save</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTempClientId(client.client_id);
                        setIsEditingClientId(false);
                      }}
                      className="p-1 bg-white hover:bg-slate-100 text-slate-500 border border-slate-200 rounded transition cursor-pointer"
                      title="Cancel"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ) : (
                  <span
                    onClick={() => {
                      setTempClientId(client.client_id);
                      setIsEditingClientId(true);
                    }}
                    className="group/serial font-mono text-xs font-semibold px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 hover:bg-sky-50 hover:text-sky-900 hover:border-sky-300 transition cursor-pointer inline-flex items-center gap-1.5"
                    title="Click to edit Serial Number / Client ID"
                  >
                    <span>{client.client_id}</span>
                    <Edit2 className="w-3 h-3 text-slate-400 group-hover/serial:text-sky-600 transition" />
                  </span>
                )}
                {client.photo_url && (
                  <span className="text-[10px] bg-emerald-50 text-emerald-800 border border-emerald-200/80 px-2 py-0.5 rounded-full font-semibold flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                    <span>Photo Verified</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-500 mt-1 flex-wrap">
                <span className="font-mono text-slate-700 font-medium">
                  Passport: {client.passport_number}
                </span>
                <span>•</span>
                <span className="text-slate-700">{client.country}</span>
                {client.occupation && (
                  <>
                    <span>•</span>
                    <span className="text-slate-600">{client.occupation}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Quick Action Buttons */}
          <div className="flex items-center gap-2 flex-wrap">
            {client.google_drive_url ? (
              <a
                href={client.google_drive_url}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition"
              >
                <FolderOpen className="w-4 h-4 text-amber-700" />
                <span>Open Google Drive Folder</span>
                <ExternalLink className="w-3 h-3 text-amber-600" />
              </a>
            ) : (
              <button
                onClick={() => setEditingClient(true)}
                className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-medium flex items-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5 text-slate-400" />
                <span>+ Add Drive Link</span>
              </button>
            )}

            <button
              onClick={() => onOpenNewApplication(client.id, client.full_name)}
              className="px-3.5 py-2 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Application</span>
            </button>

            <button
              onClick={() => setFollowUpModalOpen(true)}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
              title="Set visa follow-up reminder for this client"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>Set Follow-up</span>
            </button>

            <button
              onClick={() => setBookingModalOpen(true)}
              className="px-3 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>Book Hotel</span>
            </button>

            <button
              onClick={() => {
                setInvoiceToEdit(null);
                setCreateInvoiceModalOpen(true);
              }}
              className="px-3 py-2 bg-indigo-700 hover:bg-indigo-800 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
              title="Create an official invoice for this customer"
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>Create Invoice</span>
            </button>

            <button
              onClick={() => onOpenNewTask(client.id, client.full_name)}
              className="px-3 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-medium flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Task</span>
            </button>

            <button
              onClick={() => setEditingClient(!editingClient)}
              className="p-2 border border-slate-200 hover:bg-slate-50 text-slate-600 rounded-lg transition"
              title="Edit Client Details"
            >
              <Edit2 className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
                setDeleteConfirmOpen(true);
              }}
              className="p-2 border border-slate-200 hover:bg-red-50 text-slate-400 hover:text-red-600 rounded-lg transition"
              title="Delete Client Profile"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-2 pt-2 border-t border-slate-100 overflow-x-auto text-xs font-semibold text-slate-600">
          <button
            onClick={() => setActiveTab('overview')}
            className={`pb-2 px-3 border-b-2 transition whitespace-nowrap ${
              activeTab === 'overview'
                ? 'border-sky-700 text-sky-800'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            Client Information & Custom Fields
          </button>
          <button
            onClick={() => setActiveTab('applications')}
            className={`pb-2 px-3 border-b-2 transition flex items-center gap-1.5 whitespace-nowrap ${
              activeTab === 'applications'
                ? 'border-sky-700 text-sky-800'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            <span>Visa Applications</span>
            <span className="text-[10px] bg-slate-100 px-1.5 py-0.2 rounded-full font-bold">
              {client.applications.length}
            </span>
          </button>
          <button
            onClick={() => setActiveTab('hotels')}
            className={`pb-2 px-3 border-b-2 transition flex items-center gap-1.5 whitespace-nowrap ${
              activeTab === 'hotels'
                ? 'border-teal-700 text-teal-800 font-bold'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            <Building2 className="w-3.5 h-3.5 text-teal-700" />
            <span>Hotels</span>
            <span className="text-[10px] bg-slate-100 px-1.5 py-0.2 rounded-full font-bold">
              {client.hotel_bookings ? client.hotel_bookings.length : 0}
            </span>
          </button>
          <button
            onClick={() => setActiveTab('tasks')}
            className={`pb-2 px-3 border-b-2 transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'tasks'
                ? 'border-sky-700 text-sky-800'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            <span>Tasks</span>
            <span className="text-[10px] bg-slate-100 px-1.5 py-0.2 rounded-full font-bold">
              {client.tasks.length}
            </span>
          </button>
          <button
            onClick={() => setActiveTab('followups')}
            className={`pb-2 px-3 border-b-2 transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'followups'
                ? 'border-emerald-600 text-emerald-800 font-bold'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            <MessageSquarePlus className="w-3.5 h-3.5 text-emerald-600" />
            <span>Follow-ups</span>
            <span className="text-[10px] bg-slate-100 px-1.5 py-0.2 rounded-full font-bold">
              {client.follow_ups ? client.follow_ups.length : 0}
            </span>
          </button>
          <button
            onClick={() => setActiveTab('invoices')}
            className={`pb-2 px-3 border-b-2 transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'invoices'
                ? 'border-sky-700 text-sky-800 font-bold'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            <Receipt className="w-3.5 h-3.5 text-sky-700" />
            <span>Invoices</span>
            <span className="text-[10px] bg-slate-100 px-1.5 py-0.2 rounded-full font-bold">
              {client.invoices ? client.invoices.length : 0}
            </span>
          </button>
          <button
            onClick={() => setActiveTab('comments')}
            className={`pb-2 px-3 border-b-2 transition flex items-center gap-1.5 whitespace-nowrap ${
              activeTab === 'comments'
                ? 'border-sky-700 text-sky-800'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            <span>Comments & Notes</span>
            <span className="text-[10px] bg-slate-100 px-1.5 py-0.2 rounded-full font-bold">
              {client.comments.length}
            </span>
          </button>
          <button
            onClick={() => setActiveTab('activity')}
            className={`pb-2 px-3 border-b-2 transition whitespace-nowrap ${
              activeTab === 'activity'
                ? 'border-sky-700 text-sky-800'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            Activity Timeline
          </button>
        </div>
      </div>

      {/* Edit Form Modal/Drawer if active */}
      {editingClient && (
        <div className="bg-white rounded-2xl border border-sky-200 shadow-md p-6 space-y-4 animate-in fade-in duration-150">
          <div className="flex items-center justify-between pb-2 border-b border-slate-100">
            <h3 className="font-bold text-base text-slate-900">Edit Client Profile</h3>
            <button
              onClick={() => setEditingClient(false)}
              className="text-xs text-slate-500 hover:text-slate-800"
            >
              Cancel
            </button>
          </div>

          <form onSubmit={handleSaveEdit} className="space-y-4">
            {/* Quick Passport Scanner */}
            <div className="bg-sky-50 border border-sky-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-sky-700 shrink-0" />
                <div className="text-xs">
                  <span className="font-bold text-sky-950">Passport Scanner (Local OCR): </span>
                  <span className="text-sky-800">Upload a new passport page to automatically update Name, Passport #, Country, and DOB.</span>
                </div>
              </div>
              <input
                ref={profilePassportInputRef}
                type="file"
                accept="image/*"
                onChange={handleProfilePassportScan}
                className="hidden"
              />
              <button
                type="button"
                disabled={profileScanLoading}
                onClick={() => profilePassportInputRef.current?.click()}
                className="px-3 py-1.5 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition self-start sm:self-auto shrink-0"
              >
                {profileScanLoading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Scanning...</span>
                  </>
                ) : (
                  <>
                    <Upload className="w-3.5 h-3.5" />
                    <span>Scan Passport</span>
                  </>
                )}
              </button>
            </div>
            {profileScanMsg && (
              <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-lg font-medium flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>{profileScanMsg}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Serial Number / ID</label>
                <input
                  type="text"
                  required
                  value={editFormData.client_id || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, client_id: e.target.value })}
                  placeholder="e.g. CL-000001"
                  className="w-full px-3 py-2 border rounded-lg text-sm font-mono text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={editFormData.full_name}
                  onChange={(e) => setEditFormData({ ...editFormData, full_name: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Passport Number</label>
                <input
                  type="text"
                  required
                  value={editFormData.passport_number}
                  onChange={(e) => setEditFormData({ ...editFormData, passport_number: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg text-sm font-mono text-slate-900 uppercase"
                />
              </div>
              <div>
                <CountrySelectSearch
                  countries={countries}
                  selectedCountry={editFormData.country}
                  onSelectCountry={(c) => setEditFormData({ ...editFormData, country: c })}
                  required={true}
                  label="Country"
                  placeholder="Search country by name..."
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                <input
                  type="text"
                  value={editFormData.phone}
                  onChange={(e) => setEditFormData({ ...editFormData, phone: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">WhatsApp</label>
                <input
                  type="text"
                  value={editFormData.whatsapp}
                  onChange={(e) => setEditFormData({ ...editFormData, whatsapp: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  value={editFormData.email}
                  onChange={(e) => setEditFormData({ ...editFormData, email: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg text-sm text-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Occupation</label>
                <input
                  type="text"
                  value={editFormData.occupation}
                  onChange={(e) => setEditFormData({ ...editFormData, occupation: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Google Drive Folder URL</label>
                <input
                  type="url"
                  value={editFormData.google_drive_url}
                  onChange={(e) => setEditFormData({ ...editFormData, google_drive_url: e.target.value })}
                  placeholder="https://drive.google.com/..."
                  className="w-full px-3 py-2 border rounded-lg text-xs font-mono text-slate-900"
                />
              </div>
            </div>

            {/* Profile Photo / Visa Photo URL with Live Google Drive Converter */}
            <div className="p-3.5 bg-sky-50/60 border border-sky-200 rounded-xl space-y-2">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-bold text-sky-950 flex items-center gap-1.5">
                  <ImageIcon className="w-4 h-4 text-sky-700" />
                  <span>Profile Photo / Visa Photo (Google Drive Link or Image URL)</span>
                </label>
                {isGoogleDriveLink(editFormData.photo_url) && (
                  <span className="text-[10px] bg-sky-100 text-sky-800 px-2 py-0.5 rounded-full font-semibold flex items-center gap-1">
                    <Sparkles className="w-3 h-3" />
                    Google Drive Link Auto-Detected
                  </span>
                )}
              </div>
              <p className="text-[11px] text-sky-900 leading-relaxed">
                Paste any Google Drive shareable link (e.g. <code className="bg-white px-1 py-0.5 rounded font-mono text-slate-700">https://drive.google.com/file/d/.../view?usp=sharing</code>).
              </p>

              <div className="flex flex-col sm:flex-row gap-3 items-start">
                <div className="flex-1 w-full space-y-2">
                  <input
                    type="url"
                    value={editFormData.photo_url}
                    onChange={(e) => {
                      setEditFormData({ ...editFormData, photo_url: e.target.value });
                    }}
                    placeholder="Paste Google Drive share link or image URL..."
                    className="w-full px-3 py-2 bg-white border border-sky-300 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-600"
                  />

                  <div className="flex items-center justify-between gap-2 text-xs">
                    <label className="cursor-pointer px-3 py-1.5 bg-white hover:bg-sky-100 text-sky-800 border border-sky-300 rounded-lg text-xs font-semibold shadow-2xs flex items-center gap-1.5 transition">
                      <Upload className="w-3.5 h-3.5 text-sky-700" />
                      <span>Or Select Image File from Computer</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleFileUpload}
                        className="hidden"
                      />
                    </label>

                    {editFormData.photo_url?.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditFormData({ ...editFormData, photo_url: '' });
                        }}
                        className="text-red-600 hover:underline text-[11px]"
                      >
                        Remove Photo
                      </button>
                    )}
                  </div>
                </div>

                {/* Live Preview Box */}
                {editFormData.photo_url?.trim() && (
                  <div className="shrink-0 flex items-center gap-2.5 bg-white p-2 rounded-xl border border-sky-200 shadow-2xs">
                    <ClientAvatar
                      photoUrl={editFormData.photo_url}
                      fullName={editFormData.full_name || 'Client'}
                      size="md"
                      allowPreview={true}
                      className="rounded-lg shadow-2xs"
                    />
                    <div className="text-left text-xs space-y-0.5">
                      <div className="font-bold text-slate-900 flex items-center gap-1 text-[11px]">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Photo Preview</span>
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {isGoogleDriveLink(editFormData.photo_url)
                          ? 'Google Drive'
                          : editFormData.photo_url.startsWith('data:')
                          ? 'Uploaded Image'
                          : 'Web Image'}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingClient(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-5 py-2 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5"
              >
                {savingEdit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                <span>Save Changes</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Tab: Overview (Client info + Custom fields) */}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Standard Information */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-5 space-y-4">
            {/* Client Profile Photo Card */}
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-center space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 uppercase tracking-wide flex items-center gap-1.5">
                  <ImageIcon className="w-4 h-4 text-sky-700" />
                  <span>China Visa Photo</span>
                </span>
                {client.photo_url ? (
                  <span className="text-[10px] text-sky-800 font-semibold bg-sky-100 px-2 py-0.5 rounded-full">
                    Linked
                  </span>
                ) : (
                  <span className="text-[10px] text-slate-400 bg-slate-200 px-2 py-0.5 rounded-full">
                    No Photo
                  </span>
                )}
              </div>

              <div className="flex flex-col items-center justify-center">
                <div className="relative group cursor-pointer" onClick={() => setEditingClient(true)}>
                  <ClientAvatar
                    name={client.full_name}
                    photoUrl={client.photo_url}
                    size="xl"
                    allowPreview={true}
                    className="rounded-2xl shadow-md ring-4 ring-white"
                  />
                  {client.photo_url && (
                    <div className="absolute inset-0 bg-black/40 rounded-2xl opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-xs font-semibold gap-1">
                      <Eye className="w-4 h-4" />
                      <span>Zoom</span>
                    </div>
                  )}
                </div>
                <div className="mt-2 text-xs text-slate-600">
                  {client.photo_url ? (
                    <span className="text-emerald-700 font-medium flex items-center justify-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Google Drive Image Live
                    </span>
                  ) : (
                    <button
                      onClick={() => setEditingClient(true)}
                      className="text-sky-700 hover:text-sky-900 font-semibold underline text-xs mt-1"
                    >
                      + Add Google Drive Photo Link
                    </button>
                  )}
                </div>
              </div>
            </div>

            <h2 className="font-bold text-sm text-slate-900 uppercase tracking-wide flex items-center gap-2 pt-2 border-t border-slate-100">
              <User className="w-4 h-4 text-sky-700" />
              Standard Client Details
            </h2>

            <div className="space-y-3 text-xs">
              <div className="flex items-start justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-400">Client ID</span>
                <span className="font-mono font-semibold text-slate-800">{client.client_id}</span>
              </div>
              <div className="flex items-start justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-400">Passport Number</span>
                <span className="font-mono font-bold text-slate-900">{client.passport_number}</span>
              </div>
              <div className="flex items-start justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-400">Nationality / Country</span>
                <span className="font-medium text-slate-800">{client.country}</span>
              </div>
              <div className="flex items-start justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-400">Phone Number</span>
                <span className="text-slate-800">{client.phone || '—'}</span>
              </div>
              <div className="flex items-start justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-400">WhatsApp</span>
                <span className="text-slate-800">{client.whatsapp || '—'}</span>
              </div>
              <div className="flex items-start justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-400">Email</span>
                <span className="text-slate-800">{client.email || '—'}</span>
              </div>
              <div className="flex items-start justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-400">Date of Birth</span>
                <span className="text-slate-800">{client.date_of_birth || '—'}</span>
              </div>
              <div className="flex items-start justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-400">Address</span>
                <span className="text-slate-800 text-right max-w-[200px]">{client.address || '—'}</span>
              </div>
              <div className="flex items-start justify-between py-1.5">
                <span className="text-slate-400">Registered On</span>
                <span className="text-slate-600">{new Date(client.created_at).toLocaleDateString()}</span>
              </div>
            </div>

            {client.notes && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-1">
                <span className="font-semibold text-slate-700 block">Staff Remarks / Case Notes</span>
                <p className="text-slate-600 whitespace-pre-wrap">{client.notes}</p>
              </div>
            )}

            {/* Quick Follow-up Summary Card */}
            <div className="p-3.5 bg-emerald-50/60 border border-emerald-200/90 rounded-xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-xs text-emerald-900 flex items-center gap-1.5">
                  <MessageSquarePlus className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Client Follow-up</span>
                </span>
                <button
                  onClick={() => setFollowUpModalOpen(true)}
                  className="text-[11px] font-bold text-emerald-700 hover:text-emerald-900 hover:underline cursor-pointer"
                >
                  + Set Follow-up
                </button>
              </div>

              {client.follow_ups && client.follow_ups.filter((f) => f.status === 'Pending').length > 0 ? (
                (() => {
                  const pendingFu = client.follow_ups.filter((f) => f.status === 'Pending')[0];
                  return (
                    <div className="text-xs space-y-1">
                      <div className="font-semibold text-slate-800">{pendingFu.title}</div>
                      <div className="text-[11px] text-slate-500 flex items-center gap-2">
                        <span>Cadence: <strong>{pendingFu.cadence}</strong></span>
                        <span>•</span>
                        <span>Due: <strong className="text-emerald-800">{pendingFu.due_date}</strong></span>
                      </div>
                      <button
                        onClick={() => setActiveTab('followups')}
                        className="text-[11px] text-emerald-700 font-medium hover:underline pt-0.5 block cursor-pointer"
                      >
                        View all reminders ({client.follow_ups.length}) →
                      </button>
                    </div>
                  );
                })()
              ) : (
                <p className="text-[11px] text-slate-500">
                  No active follow-up scheduled. Click "+ Set Follow-up" to schedule a visa renewal or re-engagement check-in.
                </p>
              )}
            </div>

            {/* Quick Invoicing & Billing Summary Card */}
            <div className="p-3.5 bg-sky-50/60 border border-sky-200/90 rounded-xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-xs text-sky-900 flex items-center gap-1.5">
                  <Receipt className="w-3.5 h-3.5 text-sky-700" />
                  <span>Invoices & Billing</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setInvoiceToEdit(null);
                    setCreateInvoiceModalOpen(true);
                  }}
                  className="text-[11px] font-bold text-sky-700 hover:text-sky-900 hover:underline cursor-pointer"
                >
                  + Create Invoice
                </button>
              </div>

              {client.invoices && client.invoices.length > 0 ? (
                (() => {
                  const clientInvoices = client.invoices;
                  const activeInvoices = clientInvoices.filter((i) => i.status !== 'Cancelled');
                  const rawCur = clientInvoices[0]?.currency || 'MYR';
                  const curLabel = rawCur === 'MYR' ? 'RM' : rawCur;
                  const totalInvoiced = activeInvoices.reduce((s, i) => s + (Number(i.total_amount) || 0), 0);
                  const totalPaid = clientInvoices.reduce((s, i) => s + (Number(i.paid_amount) || 0), 0);
                  const balanceDue = activeInvoices.reduce((s, i) => s + (Number(i.balance_due) || 0), 0);

                  return (
                    <div className="text-xs space-y-1.5">
                      <div className="flex items-center justify-between font-mono pt-0.5">
                        <span className="text-slate-500 text-[11px]">Billed: <strong className="text-slate-800">{curLabel} {totalInvoiced.toFixed(2)}</strong></span>
                        <span className="text-emerald-700 text-[11px]">Paid: <strong>{curLabel} {totalPaid.toFixed(2)}</strong></span>
                        <span className={`text-[11px] font-bold ${balanceDue > 0 ? 'text-amber-800' : 'text-slate-400'}`}>
                          Due: {curLabel} {balanceDue.toFixed(2)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveTab('invoices')}
                        className="text-[11px] text-sky-700 font-medium hover:underline pt-0.5 block cursor-pointer"
                      >
                        View all invoices ({clientInvoices.length}) →
                      </button>
                    </div>
                  );
                })()
              ) : (
                <p className="text-[11px] text-slate-500">
                  No invoices generated for this client yet. Click "+ Create Invoice" to bill visa services.
                </p>
              )}
            </div>
          </div>

          {/* Smart Active Activity, Tasks, Visa, Hotel & Follow-ups Hub + Custom Profile Fields */}
          <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 shadow-xs p-5 space-y-6">
            {(() => {
              const todayStr = new Date().toISOString().slice(0, 10);
              const allApps = client.applications || [];
              const activeVisas = allApps.filter(
                (a) => a.status !== 'Returned' && a.status !== 'Rejected'
              );
              const displayedVisas = showCompletedInOverview
                ? allApps
                : activeVisas.length > 0
                ? activeVisas
                : allApps.slice(0, 1);

              const allHotels = client.hotel_bookings || [];
              const activeHotels = allHotels.filter(
                (h) => h.status === 'Confirmed' || h.status === 'Checked In'
              );
              const displayedHotels = showCompletedInOverview ? allHotels : activeHotels;

              const allTasks = [...(client.tasks || [])].sort((a, b) =>
                String(a.due_date || '').localeCompare(String(b.due_date || ''))
              );
              const pendingTasks = allTasks.filter((t) => t.status === 'Pending');
              const overdueTasks = pendingTasks.filter((t) => t.due_date && t.due_date < todayStr);
              const displayedTasks = showCompletedInOverview ? allTasks : pendingTasks;

              const allFollowUps = [...(client.follow_ups || [])].sort((a, b) =>
                String(a.due_date || '').localeCompare(String(b.due_date || ''))
              );
              const pendingFollowUps = allFollowUps.filter((f) => f.status === 'Pending');
              const overdueFollowUps = pendingFollowUps.filter((f) => f.due_date && f.due_date < todayStr);
              const displayedFollowUps = showCompletedInOverview ? allFollowUps : pendingFollowUps;

              const totalActiveCount =
                activeVisas.length + activeHotels.length + pendingTasks.length + pendingFollowUps.length;

              const urgentAlertsCount =
                overdueTasks.length +
                overdueFollowUps.length +
                activeVisas.filter((a) => a.status === 'Online Review Completed' && !a.delivery_date).length;

              return (
                <div className="space-y-5">
                  {/* Hub Header & Quick Filter Bar */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="font-bold text-sm text-slate-900 uppercase tracking-wide flex items-center gap-2">
                          <Activity className="w-4 h-4 text-sky-700" />
                          <span>Active Client Operations & Tasks Hub</span>
                        </h2>
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200">
                          {totalActiveCount} Active
                        </span>
                        {urgentAlertsCount > 0 && (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3 text-rose-600" />
                            <span>{urgentAlertsCount} Needs Attention</span>
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Smart real-time view of this client&apos;s visa progress, hotel stays, pending tasks, and follow-up reminders.
                      </p>
                    </div>

                    <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
                      {overviewActivityFilter !== 'all' && (
                        <button
                          type="button"
                          onClick={() => setOverviewActivityFilter('all')}
                          className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer"
                        >
                          Show All Sections
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowCompletedInOverview((prev) => !prev)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                          showCompletedInOverview
                            ? 'bg-sky-50 text-sky-800 border-sky-200'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {showCompletedInOverview ? 'Showing All History' : 'Active Only'}
                      </button>
                    </div>
                  </div>

                  {/* 4 Smart Interactive Category KPI Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {/* Visa KPI Card */}
                    <button
                      type="button"
                      onClick={() =>
                        setOverviewActivityFilter((prev) => (prev === 'visa' ? 'all' : 'visa'))
                      }
                      className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                        overviewActivityFilter === 'visa'
                          ? 'bg-sky-50 border-sky-400 ring-2 ring-sky-500/20'
                          : 'bg-slate-50/70 hover:bg-sky-50/50 border-slate-200/90'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-sky-800 flex items-center gap-1">
                          <FileText className="w-3.5 h-3.5 text-sky-700" />
                          <span>Visa</span>
                        </span>
                        <span className="text-xs font-extrabold px-1.5 py-0.2 rounded-md bg-sky-100 text-sky-900">
                          {activeVisas.length}
                        </span>
                      </div>
                      <div className="mt-1.5 text-xs font-semibold text-slate-900 truncate">
                        {activeVisas[0]
                          ? activeVisas[0].status
                          : allApps[0]
                          ? `${allApps[0].status}`
                          : 'No Visa Yet'}
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">
                        {allApps.length} total {allApps.length === 1 ? 'application' : 'applications'}
                      </div>
                    </button>

                    {/* Hotel KPI Card */}
                    <button
                      type="button"
                      onClick={() =>
                        setOverviewActivityFilter((prev) => (prev === 'hotel' ? 'all' : 'hotel'))
                      }
                      className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                        overviewActivityFilter === 'hotel'
                          ? 'bg-teal-50 border-teal-400 ring-2 ring-teal-500/20'
                          : 'bg-slate-50/70 hover:bg-teal-50/50 border-slate-200/90'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-teal-800 flex items-center gap-1">
                          <Building2 className="w-3.5 h-3.5 text-teal-700" />
                          <span>Hotel</span>
                        </span>
                        <span className="text-xs font-extrabold px-1.5 py-0.2 rounded-md bg-teal-100 text-teal-900">
                          {activeHotels.length}
                        </span>
                      </div>
                      <div className="mt-1.5 text-xs font-semibold text-slate-900 truncate">
                        {activeHotels[0]
                          ? activeHotels[0].hotel_name
                          : allHotels[0]
                          ? 'Checked Out'
                          : 'No Active Stay'}
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">
                        {activeHotels[0]
                          ? `Out: ${activeHotels[0].check_out_date}`
                          : `${allHotels.length} total bookings`}
                      </div>
                    </button>

                    {/* Tasks KPI Card */}
                    <button
                      type="button"
                      onClick={() =>
                        setOverviewActivityFilter((prev) => (prev === 'task' ? 'all' : 'task'))
                      }
                      className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                        overviewActivityFilter === 'task'
                          ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-500/20'
                          : 'bg-slate-50/70 hover:bg-amber-50/50 border-slate-200/90'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-amber-900 flex items-center gap-1">
                          <CheckSquare className="w-3.5 h-3.5 text-amber-700" />
                          <span>Tasks</span>
                        </span>
                        <span
                          className={`text-xs font-extrabold px-1.5 py-0.2 rounded-md ${
                            overdueTasks.length > 0
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {pendingTasks.length}
                        </span>
                      </div>
                      <div className="mt-1.5 text-xs font-semibold text-slate-900 truncate">
                        {overdueTasks.length > 0
                          ? `${overdueTasks.length} Overdue!`
                          : pendingTasks[0]
                          ? pendingTasks[0].title
                          : 'All Completed'}
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">
                        {pendingTasks[0]
                          ? `Next due: ${pendingTasks[0].due_date}`
                          : `${allTasks.length} total tasks`}
                      </div>
                    </button>

                    {/* Active Follow-ups KPI Card */}
                    <button
                      type="button"
                      onClick={() =>
                        setOverviewActivityFilter((prev) => (prev === 'followup' ? 'all' : 'followup'))
                      }
                      className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                        overviewActivityFilter === 'followup'
                          ? 'bg-emerald-50 border-emerald-400 ring-2 ring-emerald-500/20'
                          : 'bg-slate-50/70 hover:bg-emerald-50/50 border-slate-200/90'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-900 flex items-center gap-1">
                          <MessageSquarePlus className="w-3.5 h-3.5 text-emerald-700" />
                          <span>Follow-up</span>
                        </span>
                        <span
                          className={`text-xs font-extrabold px-1.5 py-0.2 rounded-md ${
                            overdueFollowUps.length > 0
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-emerald-100 text-emerald-900'
                          }`}
                        >
                          {pendingFollowUps.length}
                        </span>
                      </div>
                      <div className="mt-1.5 text-xs font-semibold text-slate-900 truncate">
                        {overdueFollowUps.length > 0
                          ? `${overdueFollowUps.length} Overdue!`
                          : pendingFollowUps[0]
                          ? pendingFollowUps[0].title
                          : 'No Pending'}
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">
                        {pendingFollowUps[0]
                          ? `Due: ${pendingFollowUps[0].due_date}`
                          : `${allFollowUps.length} total reminders`}
                      </div>
                    </button>
                  </div>

                  {/* 1. ACTIVE VISA APPLICATIONS SECTION */}
                  {(overviewActivityFilter === 'all' || overviewActivityFilter === 'visa') && (
                    <div className="rounded-xl border border-slate-200 overflow-hidden">
                      <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <FileText className="w-4 h-4 text-sky-700" />
                          <h3 className="font-bold text-xs text-slate-800 uppercase tracking-wider">
                            Active Visa Applications ({activeVisas.length})
                          </h3>
                        </div>
                        <div className="flex items-center gap-2">
                          {allApps.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setActiveTab('applications')}
                              className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer"
                            >
                              View All ({allApps.length}) →
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenNewApplication(client.id, client.full_name)}
                            className="px-2.5 py-1 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            <span>New Visa</span>
                          </button>
                        </div>
                      </div>

                      {displayedVisas.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-400">
                          No active visa application for this client. Click &quot;+ New Visa&quot; to start one.
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {displayedVisas.map((app) => {
                            const statusConf = STATUS_CONFIG[app.status] || STATUS_CONFIG['Upcoming'];
                            const isCompletedVisa =
                              app.status === 'Returned' || app.status === 'Rejected';

                            return (
                              <div
                                key={app.id}
                                className={`p-3.5 space-y-2.5 transition ${
                                  isCompletedVisa ? 'bg-slate-50/60' : 'hover:bg-slate-50/50'
                                }`}
                              >
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                                  <div>
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="font-mono text-xs font-bold text-sky-900 bg-sky-50 px-2 py-0.5 rounded border border-sky-200">
                                        {app.application_id}
                                      </span>
                                      <span className="font-bold text-sm text-slate-900">
                                        {app.visa_type_name}
                                      </span>
                                      {isCompletedVisa && !showCompletedInOverview && (
                                        <span className="text-[10px] font-semibold text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
                                          Latest Completed Visa
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
                                      <span>
                                        Officer:{' '}
                                        <strong className="text-slate-700">
                                          {app.assigned_user_name || 'Unassigned'}
                                        </strong>
                                      </span>
                                      <span>•</span>
                                      <span>Created {new Date(app.created_at).toLocaleDateString()}</span>
                                      {app.delivery_date && (
                                        <>
                                          <span>•</span>
                                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.2 rounded border border-emerald-200">
                                            <Calendar className="w-3 h-3 text-emerald-700" />
                                            {app.status === 'Upcoming' ? 'Scheduled:' : 'Delivery:'}{' '}
                                            {app.delivery_date}
                                          </span>
                                        </>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
                                    <span
                                      className={`text-[11px] px-2.5 py-1 rounded-full border font-semibold flex items-center gap-1.5 ${statusConf.bgClass} ${statusConf.textClass} ${statusConf.borderClass}`}
                                    >
                                      <span className={`w-1.5 h-1.5 rounded-full ${statusConf.dotClass}`} />
                                      {app.status}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => onOpenStatusModal(app.id)}
                                      className="px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-lg text-xs font-semibold transition cursor-pointer"
                                    >
                                      Change Status
                                    </button>
                                  </div>
                                </div>

                                {!app.delivery_date && app.status === 'Online Review Completed' && (
                                  <div className="p-2.5 bg-amber-50 border border-amber-300 rounded-lg text-xs flex items-center justify-between gap-2">
                                    <span className="text-amber-950 flex items-center gap-1.5">
                                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                      <span>
                                        <strong>Delivery Date Missing:</strong> Schedule a delivery date for this completed online review.
                                      </span>
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => onOpenStatusModal(app.id)}
                                      className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-md text-[11px] font-bold shrink-0 cursor-pointer"
                                    >
                                      Set Date
                                    </button>
                                  </div>
                                )}

                                {stripFlightScheduleTags(app.notes) && (
                                  <p className="text-xs text-slate-600 bg-slate-50 px-3 py-2 rounded-lg border border-slate-100">
                                    {stripFlightScheduleTags(app.notes)}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 2. ACTIVE HOTEL STAYS & ROOM ASSIGNMENTS SECTION */}
                  {(overviewActivityFilter === 'all' || overviewActivityFilter === 'hotel') && (
                    <div className="rounded-xl border border-slate-200 overflow-hidden">
                      <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Building2 className="w-4 h-4 text-teal-700" />
                          <h3 className="font-bold text-xs text-slate-800 uppercase tracking-wider">
                            Active Hotel Bookings ({activeHotels.length})
                          </h3>
                        </div>
                        <div className="flex items-center gap-2">
                          {allHotels.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setActiveTab('hotels')}
                              className="text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
                            >
                              View All ({allHotels.length}) →
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setBookingModalOpen(true)}
                            className="px-2.5 py-1 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            <span>Book Hotel</span>
                          </button>
                        </div>
                      </div>

                      {displayedHotels.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-400">
                          No active hotel stay right now.{' '}
                          {allHotels.length > 0 ? (
                            <button
                              type="button"
                              onClick={() => setActiveTab('hotels')}
                              className="text-teal-700 font-semibold hover:underline cursor-pointer"
                            >
                              View {allHotels.length} past booking(s) →
                            </button>
                          ) : (
                            'Click "+ Book Hotel" to assign a hotel room.'
                          )}
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {displayedHotels.map((booking) => {
                            const segments = getBookingStaySegments(booking);
                            const guests = getBookingGuests(booking);
                            const isMultiHotel = segments.length > 1;
                            const totalNights = calculateStayNights(
                              booking.check_in_date,
                              booking.check_out_date
                            );
                            const parsedPrice = parseHotelPriceInput(getBookingPriceString(booking));

                            return (
                              <div
                                key={booking.id}
                                className="p-3.5 hover:bg-slate-50/50 transition space-y-2.5"
                              >
                                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
                                  <div>
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="font-mono text-xs font-bold text-teal-800 bg-teal-50 px-2 py-0.5 rounded border border-teal-200">
                                        {booking.booking_reference}
                                      </span>
                                      <span className="font-bold text-sm text-slate-900 flex items-center gap-1.5">
                                        <Building2 className="w-3.5 h-3.5 text-teal-700" />
                                        {booking.hotel_name}
                                      </span>
                                      <span
                                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                          booking.status === 'Checked In'
                                            ? 'bg-sky-50 text-sky-800 border-sky-200'
                                            : booking.status === 'Confirmed'
                                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                            : 'bg-slate-100 text-slate-700 border-slate-200'
                                        }`}
                                      >
                                        {booking.status}
                                      </span>
                                      {guests.length > 1 && (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-50 text-teal-800 border border-teal-200 text-[10px] font-bold">
                                          <Users className="w-3 h-3 text-teal-700" />
                                          {guests.length} in Room
                                        </span>
                                      )}
                                      {isMultiHotel && (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold">
                                          <ArrowRightLeft className="w-3 h-3 text-indigo-600" />
                                          {segments.length} Hotels
                                        </span>
                                      )}
                                    </div>

                                    <div className="text-[11px] text-slate-600 mt-1 flex items-center gap-2 flex-wrap">
                                      <span className="flex items-center gap-1">
                                        <BedDouble className="w-3.5 h-3.5 text-slate-400" />
                                        <strong>{booking.room_type_name || 'Standard'}</strong>
                                      </span>
                                      <span>•</span>
                                      <span className="font-mono font-semibold text-slate-800">
                                        {booking.check_in_date} →{' '}
                                        <strong className="text-amber-900">{booking.check_out_date}</strong>
                                      </span>
                                      <span>•</span>
                                      <span className="font-bold text-teal-800">
                                        {totalNights} {totalNights === 1 ? 'Night' : 'Nights'}
                                      </span>
                                      {parsedPrice.total !== null && (
                                        <>
                                          <span>•</span>
                                          <span className="font-bold text-emerald-800 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
                                            Total: {parsedPrice.total.toLocaleString()}
                                          </span>
                                        </>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-1.5 self-start shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedBookingForDetail(booking);
                                        setOpenChangeHotelInProfile(true);
                                        setBookingDetailModalOpen(true);
                                      }}
                                      className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition cursor-pointer"
                                    >
                                      <ArrowRightLeft className="w-3 h-3 text-indigo-600" />
                                      <span>Change Hotel</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedBookingForDetail(booking);
                                        setOpenChangeHotelInProfile(false);
                                        setBookingDetailModalOpen(true);
                                      }}
                                      className="px-2.5 py-1 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer"
                                    >
                                      <Eye className="w-3 h-3 text-slate-500" />
                                      <span>Details</span>
                                    </button>
                                  </div>
                                </div>

                                {isMultiHotel && (
                                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                    {segments.map((seg, sIdx) => (
                                      <span
                                        key={seg.id}
                                        className="inline-flex items-center gap-1 text-[10px] bg-indigo-50/70 text-indigo-900 border border-indigo-200/80 px-2 py-0.5 rounded-md font-medium"
                                      >
                                        <strong className="text-indigo-700">#{sIdx + 1}</strong>{' '}
                                        {seg.hotel_name} ({seg.check_in_date} → {seg.check_out_date})
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* PERSONALIZED CLIENT EMAIL TEXT (Minimized by default) */}
                  <ClientEmailTextPanel client={client} defaultExpanded={false} />

                  {/* 3. ACTIVE / PENDING TASKS SECTION */}
                  {(overviewActivityFilter === 'all' || overviewActivityFilter === 'task') && (
                    <div className="rounded-xl border border-slate-200 overflow-hidden">
                      <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <CheckSquare className="w-4 h-4 text-amber-700" />
                          <h3 className="font-bold text-xs text-slate-800 uppercase tracking-wider">
                            Pending Tasks & Action Items ({pendingTasks.length})
                          </h3>
                          {overdueTasks.length > 0 && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">
                              {overdueTasks.length} Overdue
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {allTasks.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setActiveTab('tasks')}
                              className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer"
                            >
                              View All ({allTasks.length}) →
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenNewTask(client.id, client.full_name)}
                            className="px-2.5 py-1 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            <span>Add Task</span>
                          </button>
                        </div>
                      </div>

                      {displayedTasks.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-400">
                          No pending tasks for {client.full_name}. Click &quot;+ Add Task&quot; to assign a task.
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {displayedTasks.map((task) => {
                            const priorityBadge = getPriorityBadge(task.priority);
                            const isCompleted = task.status === 'Completed';
                            const isOverdue = !isCompleted && task.due_date && task.due_date < todayStr;
                            const isDueToday = !isCompleted && task.due_date === todayStr;

                            return (
                              <div
                                key={task.id}
                                className={`p-3.5 flex items-center justify-between gap-3 transition ${
                                  isCompleted
                                    ? 'bg-slate-50/60 opacity-75'
                                    : isOverdue
                                    ? 'bg-rose-50/40 hover:bg-rose-50/70'
                                    : 'hover:bg-slate-50'
                                }`}
                              >
                                <div className="flex items-start gap-3 min-w-0">
                                  {/^Upcoming Client\s*-/i.test(task.title || '') ? (
                                    <div
                                      title="Upcoming Client — change application status or delete application to remove"
                                      className="w-5 h-5 mt-0.5 rounded bg-sky-100 border border-sky-200 flex items-center justify-center shrink-0 text-sky-700"
                                    >
                                      <Calendar className="w-3.5 h-3.5" />
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => handleToggleTask(task.id)}
                                      title={isCompleted ? 'Mark as Pending' : 'Mark Task Completed'}
                                      className={`w-5 h-5 mt-0.5 rounded border flex items-center justify-center shrink-0 transition cursor-pointer ${
                                        isCompleted
                                          ? 'bg-emerald-600 border-emerald-600 text-white'
                                          : 'border-slate-300 hover:border-sky-600 bg-white'
                                      }`}
                                    >
                                      {isCompleted && <CheckSquare className="w-3.5 h-3.5" />}
                                    </button>
                                  )}

                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span
                                        className={`font-semibold text-xs sm:text-sm ${
                                          isCompleted ? 'line-through text-slate-400' : 'text-slate-900'
                                        }`}
                                      >
                                        {task.title}
                                      </span>
                                      {isOverdue && (
                                        <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-rose-100 text-rose-800 border border-rose-200">
                                          Overdue
                                        </span>
                                      )}
                                      {isDueToday && (
                                        <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-200">
                                          Due Today
                                        </span>
                                      )}
                                      {task.is_delivery_task === 1 && (
                                        <span className="text-[10px] font-bold text-emerald-800 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
                                          Delivery Task
                                        </span>
                                      )}
                                    </div>
                                    {task.description && (
                                      <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                                        {task.description}
                                      </p>
                                    )}
                                    <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-1">
                                      <span className={isOverdue ? 'text-rose-600 font-semibold' : ''}>
                                        Due: {task.due_date}
                                      </span>
                                      <span>•</span>
                                      <span>Assigned: {task.assigned_user_name || 'Staff'}</span>
                                    </div>
                                  </div>
                                </div>

                                <span
                                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${priorityBadge.bg}`}
                                >
                                  {task.priority}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 4. ACTIVE FOLLOW-UP REMINDERS SECTION */}
                  {(overviewActivityFilter === 'all' || overviewActivityFilter === 'followup') && (
                    <div className="rounded-xl border border-slate-200 overflow-hidden">
                      <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <MessageSquarePlus className="w-4 h-4 text-emerald-700" />
                          <h3 className="font-bold text-xs text-slate-800 uppercase tracking-wider">
                            Active Follow-up Reminders ({pendingFollowUps.length})
                          </h3>
                          {overdueFollowUps.length > 0 && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">
                              {overdueFollowUps.length} Overdue
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {allFollowUps.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setActiveTab('followups')}
                              className="text-[11px] font-semibold text-emerald-700 hover:underline cursor-pointer"
                            >
                              View All ({allFollowUps.length}) →
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setFollowUpModalOpen(true)}
                            className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            <span>Set Follow-up</span>
                          </button>
                        </div>
                      </div>

                      {displayedFollowUps.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-400">
                          No active follow-up reminders scheduled. Click &quot;+ Set Follow-up&quot; to schedule a check-in.
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {displayedFollowUps.map((f) => {
                            const isCompleted = f.status === 'Completed';
                            const waLink = getWhatsAppLink(
                              client.phone || client.whatsapp,
                              f.message_template
                            );
                            const isOverdue = !isCompleted && f.due_date && f.due_date < todayStr;

                            return (
                              <div
                                key={f.id}
                                className={`p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition ${
                                  isCompleted
                                    ? 'bg-slate-50/60 opacity-75'
                                    : isOverdue
                                    ? 'bg-rose-50/40 hover:bg-rose-50/70'
                                    : 'hover:bg-slate-50'
                                }`}
                              >
                                <div className="flex items-start gap-3 min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => handleToggleFollowUp(f)}
                                    title={isCompleted ? 'Mark as Pending' : 'Mark Follow-up Completed'}
                                    className={`w-5 h-5 mt-0.5 rounded-md border flex items-center justify-center shrink-0 transition cursor-pointer ${
                                      isCompleted
                                        ? 'bg-emerald-600 border-emerald-600 text-white'
                                        : 'border-slate-300 hover:border-emerald-500 bg-white'
                                    }`}
                                  >
                                    {isCompleted && <CheckCircle2 className="w-3.5 h-3.5" />}
                                  </button>

                                  <div className="min-w-0 space-y-1">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span
                                        className={`font-semibold text-xs sm:text-sm ${
                                          isCompleted ? 'line-through text-slate-400' : 'text-slate-900'
                                        }`}
                                      >
                                        {f.title}
                                      </span>
                                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                                        {f.cadence}
                                      </span>
                                      <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                                        {f.channel}
                                      </span>
                                      <span
                                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                          isCompleted
                                            ? 'bg-slate-100 text-slate-600 border-slate-200'
                                            : isOverdue
                                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                                            : 'bg-amber-50 text-amber-700 border-amber-200'
                                        }`}
                                      >
                                        {isCompleted ? 'Completed' : isOverdue ? 'Overdue' : 'Active'}
                                      </span>
                                    </div>

                                    {f.reason && (
                                      <div className="text-xs text-slate-600">
                                        <span className="font-medium text-slate-500">Reason: </span>
                                        {f.reason}
                                      </div>
                                    )}

                                    <div className="flex items-center gap-2 text-[11px] text-slate-400">
                                      <Calendar className="w-3 h-3 text-slate-400" />
                                      <span>
                                        Due:{' '}
                                        <strong className={isOverdue ? 'text-rose-600' : 'text-slate-700'}>
                                          {f.due_date}
                                        </strong>
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                                  {waLink && !isCompleted && (
                                    <a
                                      href={waLink}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-semibold flex items-center gap-1 shadow-2xs transition"
                                    >
                                      <Send className="w-3 h-3" />
                                      <span>WhatsApp</span>
                                    </a>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Custom Profile Fields (Configured in Settings) */}
            <div className="pt-4 border-t border-slate-100 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-bold text-sm text-slate-900 uppercase tracking-wide flex items-center gap-2">
                  <Briefcase className="w-4 h-4 text-sky-700" />
                  Custom Profile Attributes (Configured Fields)
                </h2>
                <span className="text-[11px] text-slate-400">
                  Customizable by Super Admin
                </span>
              </div>

              {client.custom_values.length === 0 ? (
                <div className="p-5 text-center text-slate-400 text-xs border border-dashed border-slate-200 rounded-xl">
                  No custom attribute values recorded for this client yet. Super Admin can manage custom fields under Settings → Client Fields.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {client.custom_values.map((cv) => (
                    <div key={cv.field_id} className="p-3 bg-slate-50 rounded-xl border border-slate-100 space-y-1">
                      <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">
                        {cv.field_label}
                      </span>
                      <span className="text-sm font-medium text-slate-900 block break-words">
                        {cv.field_value || '—'}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Quick Google Drive Banner */}
              <div className="p-4 bg-gradient-to-r from-amber-50 to-orange-50 rounded-xl border border-amber-200 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-amber-500/20 text-amber-800 flex items-center justify-center shrink-0">
                    <FolderOpen className="w-5 h-5 text-amber-700" />
                  </div>
                  <div>
                    <h4 className="font-bold text-sm text-amber-950">
                      Google Drive Client Repository
                    </h4>
                    <p className="text-xs text-amber-800">
                      {client.google_drive_url
                        ? 'Secure link to client photos, passports, flight bookings & invitation letters.'
                        : 'No Google Drive folder URL linked yet.'}
                    </p>
                  </div>
                </div>

                {client.google_drive_url ? (
                  <a
                    href={client.google_drive_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition shrink-0"
                  >
                    <span>Open Drive</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                ) : (
                  <button
                    onClick={() => setEditingClient(true)}
                    className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-semibold shadow-xs shrink-0"
                  >
                    Link Folder
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab: Visa Applications */}
      {activeTab === 'applications' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-sm text-slate-900">
              China Visa Applications ({client.applications.length})
            </h2>
            <button
              onClick={() => onOpenNewApplication(client.id, client.full_name)}
              className="px-3 py-1.5 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Application</span>
            </button>
          </div>

          <div className="space-y-3">
            {client.applications.length === 0 ? (
              <div className="p-8 text-center text-slate-400 text-xs bg-white rounded-xl border border-slate-200">
                No visa applications recorded yet. Click [New Application] to create one.
              </div>
            ) : (
              client.applications.map((app) => {
                const statusConf = STATUS_CONFIG[app.status];
                return (
                  <div
                    key={app.id}
                    className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-slate-500">
                            {app.application_id}
                          </span>
                          <span className="font-bold text-slate-900 text-base">
                            {app.visa_type_name}
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          Assigned Officer: <span className="text-slate-700 font-medium">{app.assigned_user_name || 'Unassigned'}</span> • Created {new Date(app.created_at).toLocaleDateString()}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <span
                          className={`text-xs px-3 py-1 rounded-full border font-semibold flex items-center gap-1.5 ${statusConf.bgClass} ${statusConf.textClass} ${statusConf.borderClass}`}
                        >
                          <span className={`w-2 h-2 rounded-full ${statusConf.dotClass}`} />
                          {app.status}
                        </span>

                        <button
                          onClick={() => onOpenStatusModal(app.id)}
                          className="px-3 py-1 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-lg text-xs font-semibold transition"
                        >
                          Change Status
                        </button>

                        <button
                          onClick={() => setAppToDelete({ id: app.id, application_id: app.application_id })}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                          title="Delete Application"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Delivery / Upcoming Date Notification Banner or Missing Delivery Date Warning */}
                    {app.delivery_date ? (
                      <div className={`p-3 border rounded-lg text-xs flex items-center justify-between ${
                        app.status === 'Upcoming'
                          ? 'bg-sky-50 border-sky-200 text-sky-950'
                          : 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      }`}>
                        <div className="flex items-center gap-2">
                          <Calendar className={`w-4 h-4 ${app.status === 'Upcoming' ? 'text-sky-700' : 'text-emerald-700'}`} />
                          <span>
                            {app.status === 'Upcoming' ? 'Upcoming Client Scheduled on:' : 'Delivery Scheduled on:'}{' '}
                            <strong className="font-bold">{app.delivery_date}</strong>
                          </span>
                        </div>
                        <span className={`text-[11px] font-medium ${app.status === 'Upcoming' ? 'text-sky-800' : 'text-emerald-800'}`}>
                          Auto-linked to Calendar Task
                        </span>
                      </div>
                    ) : app.status === 'Online Review Completed' ? (
                      <div className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-amber-950">
                          <AlertTriangle className="w-4 h-4 text-amber-600 animate-pulse shrink-0" />
                          <span>
                            <strong className="font-bold">Delivery Date Not Set:</strong> Application is marked{' '}
                            <strong>Online Review Completed</strong>, but no delivery date has been scheduled yet.
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenStatusModal(app.id)}
                          className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold shadow-2xs transition cursor-pointer shrink-0 self-start sm:self-auto"
                        >
                          Set Delivery Date
                        </button>
                      </div>
                    ) : null}

                    {stripFlightScheduleTags(app.notes) && (
                      <p className="text-xs text-slate-600 bg-slate-50 p-3 rounded-lg border border-slate-100">
                        {stripFlightScheduleTags(app.notes)}
                      </p>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Tab: Hotels */}
      {activeTab === 'hotels' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-bold text-sm text-slate-900">
                Hotel Reservations for {client.full_name} ({client.hotel_bookings ? client.hotel_bookings.length : 0})
              </h2>
              <p className="text-xs text-slate-500">
                Assigned hotels, room categories, check-in/out dates and comments. Check-out dates are automatically scheduled to the calendar & tasks.
              </p>
            </div>
            <button
              onClick={() => setBookingModalOpen(true)}
              className="px-3.5 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs transition"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Assign Hotel</span>
            </button>
          </div>

          <div className="space-y-3">
            {(!client.hotel_bookings || client.hotel_bookings.length === 0) ? (
              <div className="p-8 text-center text-slate-400 text-xs bg-white rounded-xl border border-dashed border-slate-200">
                <Building2 className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                No hotel bookings recorded for this client yet. Click &quot;Assign Hotel&quot; to book a room.
              </div>
            ) : (
              client.hotel_bookings.map((booking) => {
                const segments = getBookingStaySegments(booking);
                const guests = getBookingGuests(booking);
                const isMultiHotel = segments.length > 1;
                const totalNights = calculateStayNights(booking.check_in_date, booking.check_out_date);

                return (
                  <div
                    key={booking.id}
                    className="p-5 bg-white rounded-xl border border-slate-200 shadow-xs hover:border-teal-300 transition space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold text-teal-800 bg-teal-50 px-2 py-0.5 rounded border border-teal-200">
                            {booking.booking_reference}
                          </span>
                          {guests.length > 1 && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-50 text-teal-800 border border-teal-200 text-[10px] font-bold">
                              <Users className="w-3 h-3 text-teal-700" />
                              <span>{guests.length} Clients in Same Room</span>
                            </span>
                          )}
                          {isMultiHotel && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold">
                              <ArrowRightLeft className="w-3 h-3 text-indigo-600" />
                              <span>{segments.length} Hotels on Card</span>
                            </span>
                          )}
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                              booking.status === 'Checked In'
                                ? 'bg-sky-50 text-sky-800 border-sky-200'
                                : booking.status === 'Confirmed'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : booking.status === 'Checked Out'
                                ? 'bg-slate-100 text-slate-700 border-slate-200'
                                : 'bg-red-50 text-red-700 border-red-200'
                            }`}
                          >
                            {booking.status}
                          </span>
                        </div>
                        <h3 className="font-bold text-base text-slate-900 mt-1 flex items-center gap-2">
                          <Building2 className="w-4 h-4 text-teal-700" />
                          <span>{booking.hotel_name}</span>
                          {booking.hotel_city && (
                            <span className="text-xs font-normal text-slate-500">
                              • {booking.hotel_city}
                            </span>
                          )}
                        </h3>
                        <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                          <BedDouble className="w-3.5 h-3.5 text-slate-400" />
                          <span>Room: <strong className="text-slate-800">{booking.room_type_name || 'Standard'}</strong></span>
                          <span>•</span>
                          <span>Guests: {booking.guest_count}</span>
                          {booking.room_count > 1 && <span>• Rooms: {booking.room_count}</span>}
                          <span>•</span>
                          <span className="font-semibold text-teal-800">
                            {totalNights} {totalNights === 1 ? 'Night' : 'Nights'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-start">
                        <button
                          onClick={() => {
                            setSelectedBookingForDetail(booking);
                            setOpenChangeHotelInProfile(true);
                            setBookingDetailModalOpen(true);
                          }}
                          className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded-lg text-xs font-bold flex items-center gap-1 transition cursor-pointer"
                        >
                          <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-600" />
                          <span>+ Change Hotel</span>
                        </button>
                        <button
                          onClick={() => {
                            setSelectedBookingForDetail(booking);
                            setOpenChangeHotelInProfile(false);
                            setBookingDetailModalOpen(true);
                          }}
                          className="px-3 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg text-xs font-semibold flex items-center gap-1 transition cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5 text-slate-500" />
                          <span>View / Edit</span>
                        </button>
                      </div>
                    </div>

                    {/* Roommates / Co-Guests in Same Room */}
                    {guests.length > 1 && (
                      <div className="p-2.5 bg-teal-50/40 border border-teal-200/80 rounded-xl space-y-1.5">
                        <div className="text-[11px] font-bold text-teal-950 flex items-center gap-1.5">
                          <Users className="w-3.5 h-3.5 text-teal-700" />
                          <span>Customers Sharing This Room ({guests.length})</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {guests.map((g, idx) => (
                            <div
                              key={g.client_id}
                              className="flex items-center gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-teal-100 shadow-2xs"
                            >
                              <ClientAvatar
                                fullName={g.client_name || 'Client'}
                                photoUrl={g.client_photo_url}
                                size="sm"
                              />
                              <div className="text-xs">
                                <div className="font-bold text-slate-900 flex items-center gap-1">
                                  <span>{g.client_name}</span>
                                  <span className="text-[9px] font-extrabold px-1.5 py-0.2 rounded bg-teal-50 text-teal-800 border border-teal-200">
                                    {idx === 0 ? 'Primary' : `#${idx + 1}`}
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-500 font-mono">
                                  {g.passport_number || g.client_code}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Multi-Hotel Stays Breakdown or Single Stay Dates Box */}
                    {isMultiHotel ? (
                      <div className="p-3 bg-indigo-50/40 rounded-xl border border-indigo-200/80 space-y-2">
                        <div className="flex items-center justify-between text-xs pb-1.5 border-b border-indigo-100">
                          <span className="font-bold text-indigo-950 flex items-center gap-1.5">
                            <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-700" />
                            Assigned Hotels by Check-in & Check-out Date
                          </span>
                          <span className="text-[11px] font-bold text-indigo-800 bg-white px-2 py-0.5 rounded border border-indigo-200">
                            {booking.check_in_date} → {booking.check_out_date} ({totalNights} Nights)
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {segments.map((seg, idx) => {
                            const segNights = calculateStayNights(seg.check_in_date, seg.check_out_date);
                            return (
                              <div
                                key={seg.id}
                                className="p-2.5 bg-white rounded-lg border border-indigo-100 text-xs space-y-1 shadow-2xs"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold text-slate-900 truncate flex items-center gap-1.5">
                                    <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-extrabold">
                                      Stay #{idx + 1}
                                    </span>
                                    <span className="truncate">{seg.hotel_name}</span>
                                  </span>
                                  <span className="text-[10px] font-bold text-teal-800 bg-teal-50 px-1.5 py-0.5 rounded border border-teal-200 shrink-0">
                                    {segNights}N
                                  </span>
                                </div>
                                <div className="flex items-center justify-between text-[11px] text-slate-600">
                                  <span className="font-mono font-semibold text-slate-800 flex items-center gap-1">
                                    <span>{seg.check_in_date}</span>
                                    <ArrowRight className="w-3 h-3 text-slate-400" />
                                    <span className="text-emerald-800 font-bold">{seg.check_out_date}</span>
                                  </span>
                                  {seg.room_type_name && (
                                    <span className="text-slate-500 truncate max-w-[120px]">{seg.room_type_name}</span>
                                  )}
                                </div>
                                {seg.note && (
                                  <div className="text-[10px] text-indigo-800 bg-indigo-50 px-1.5 py-0.5 rounded">
                                    {seg.note}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-3 rounded-lg border border-slate-100 text-xs">
                        <div className="flex items-center gap-2 text-slate-700">
                          <Calendar className="w-4 h-4 text-emerald-600 shrink-0" />
                          <div>
                            <span className="text-[10px] text-slate-400 block uppercase font-bold">Check-In</span>
                            <span className="font-semibold text-slate-900">{booking.check_in_date}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 text-slate-700">
                          <Calendar className="w-4 h-4 text-amber-600 shrink-0" />
                          <div>
                            <span className="text-[10px] text-slate-400 block uppercase font-bold">Check-Out (Auto Calendar)</span>
                            <span className="font-bold text-amber-900">{booking.check_out_date}</span>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Price & Payment Breakdown */}
                    {(() => {
                      const parsed = parseHotelPriceInput(getBookingPriceString(booking));
                      if (parsed.total === null) return null;
                      return (
                        <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-50/70 p-3 rounded-lg border border-emerald-200/80 text-xs">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <DollarSign className="w-4 h-4 text-emerald-700 shrink-0" />
                            <span className="font-bold text-emerald-950">Payments:</span>
                            {parsed.steps.map((step, idx) => (
                              <React.Fragment key={idx}>
                                {idx > 0 && <span className="font-bold text-emerald-700">+</span>}
                                <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-semibold text-slate-800">
                                  {step.amount.toLocaleString()}
                                  {step.note ? ` (${step.note})` : ''}
                                </span>
                              </React.Fragment>
                            ))}
                          </div>
                          <span className="px-2.5 py-1 rounded-lg bg-emerald-700 text-white font-extrabold">
                            Total: {parsed.total.toLocaleString()}
                          </span>
                        </div>
                      );
                    })()}

                    {/* Staff Comment */}
                    {booking.comment && (
                      <div className="p-3 bg-teal-50/50 border border-teal-100 rounded-lg text-xs text-teal-950">
                        <strong className="font-semibold text-teal-900 block mb-0.5">Booking Comment:</strong>
                        <p className="whitespace-pre-wrap">{booking.comment}</p>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Tab: Tasks */}
      {activeTab === 'tasks' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-sm text-slate-900">
              Tasks Linked to {client.full_name} ({client.tasks.length})
            </h2>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setFollowUpModalOpen(true)}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs transition-colors"
                title="Schedule a 1-month or 2-month recurring visa follow-up reminder"
              >
                <MessageSquarePlus className="w-3.5 h-3.5" />
                <span>+ Follow-up</span>
              </button>
              <button
                onClick={() => onOpenNewTask(client.id, client.full_name)}
                className="px-3 py-1.5 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Task</span>
              </button>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-xs divide-y divide-slate-100">
            {client.tasks.length === 0 ? (
              <div className="p-8 text-center text-slate-400 text-xs">
                No tasks assigned for this client.
              </div>
            ) : (
              client.tasks.map((task) => {
                const priorityBadge = getPriorityBadge(task.priority);
                const isCompleted = task.status === 'Completed';

                return (
                  <div
                    key={task.id}
                    className="p-4 flex items-center justify-between gap-3 hover:bg-slate-50 transition"
                  >
                    <div className="flex items-center gap-3">
                      {/^Upcoming Client\s*-/i.test(task.title || '') ? (
                        <div
                          title="Upcoming Client — change application status or delete application to remove"
                          className="w-5 h-5 rounded bg-sky-100 border border-sky-200 flex items-center justify-center shrink-0 text-sky-700"
                        >
                          <Calendar className="w-3.5 h-3.5" />
                        </div>
                      ) : (
                        <button
                          onClick={() => handleToggleTask(task.id)}
                          className={`w-5 h-5 rounded border flex items-center justify-center transition ${
                            isCompleted
                              ? 'bg-emerald-600 border-emerald-600 text-white'
                              : 'border-slate-300 hover:border-sky-600'
                          }`}
                        >
                          {isCompleted && <CheckSquare className="w-3.5 h-3.5" />}
                        </button>
                      )}

                      <div>
                        <div
                          className={`font-semibold text-sm ${
                            isCompleted ? 'line-through text-slate-400' : 'text-slate-900'
                          }`}
                        >
                          {task.title}
                        </div>
                        {task.description && (
                          <div className="text-xs text-slate-500 mt-0.5">{task.description}</div>
                        )}
                        <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-1">
                          <span>Due: {task.due_date}</span>
                          <span>•</span>
                          <span>Assigned: {task.assigned_user_name || 'Staff'}</span>
                          {task.is_delivery_task === 1 && (
                            <span className="text-[10px] font-bold text-emerald-800 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
                              Delivery Task
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${priorityBadge.bg}`}
                    >
                      {task.priority}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Tab: Follow-ups & Reminders */}
      {activeTab === 'followups' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <h2 className="font-bold text-sm text-slate-900">
                Follow-up Reminders ({client.follow_ups?.length || 0})
              </h2>
              <p className="text-xs text-slate-500">
                Automated and scheduled re-engagement check-ins for {client.full_name}
              </p>
            </div>
            <button
              onClick={() => setFollowUpModalOpen(true)}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs transition active:scale-95 cursor-pointer"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>Set Follow-up</span>
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs divide-y divide-slate-100 overflow-hidden">
            {!client.follow_ups || client.follow_ups.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto">
                  <MessageSquarePlus className="w-6 h-6" />
                </div>
                <div className="font-semibold text-sm text-slate-800">
                  No Follow-up Reminders Set
                </div>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  Keep in touch with {client.full_name} for recurring visa renewals, inquiries, or return follow-ups.
                </p>
                <button
                  onClick={() => setFollowUpModalOpen(true)}
                  className="mt-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl shadow-xs inline-flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                  <span>Set Follow-up Reminder</span>
                </button>
              </div>
            ) : (
              client.follow_ups.map((f) => {
                const isCompleted = f.status === 'Completed';
                const waLink = getWhatsAppLink(client.phone || client.whatsapp, f.message_template);
                const isOverdue = !isCompleted && f.due_date && new Date(f.due_date).getTime() < new Date().setHours(0, 0, 0, 0);

                return (
                  <div
                    key={f.id}
                    className={`p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                      isCompleted ? 'bg-slate-50/70 opacity-80' : 'hover:bg-slate-50/50'
                    }`}
                  >
                    <div className="flex items-start gap-3.5 min-w-0">
                      <button
                        onClick={() => handleToggleFollowUp(f)}
                        className={`w-5 h-5 mt-0.5 rounded-md border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                          isCompleted
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'border-slate-300 hover:border-emerald-500'
                        }`}
                        title={isCompleted ? 'Mark as Pending' : 'Mark as Completed'}
                      >
                        {isCompleted && <CheckCircle2 className="w-3.5 h-3.5" />}
                      </button>

                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`font-semibold text-sm ${
                              isCompleted ? 'line-through text-slate-400' : 'text-slate-900'
                            }`}
                          >
                            {f.title}
                          </span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                            {f.cadence}
                          </span>
                          <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                            {f.channel}
                          </span>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                              isCompleted
                                ? 'bg-slate-100 text-slate-600 border-slate-200'
                                : isOverdue
                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200'
                            }`}
                          >
                            {isCompleted ? 'Completed' : isOverdue ? 'Overdue' : 'Pending'}
                          </span>
                        </div>

                        {f.reason && (
                          <div className="text-xs text-slate-600">
                            <span className="font-medium text-slate-500">Reason: </span>
                            {f.reason}
                          </div>
                        )}

                        {f.message_template && (
                          <div className="p-2.5 bg-slate-50 border border-slate-200/70 rounded-xl text-xs text-slate-700 font-mono italic max-w-xl">
                            "{f.message_template}"
                          </div>
                        )}

                        <div className="flex items-center gap-3 text-[11px] text-slate-400 pt-1">
                          <span className="flex items-center gap-1 font-medium">
                            <Calendar className="w-3 h-3 text-slate-400" />
                            Due: <strong className={isOverdue ? 'text-rose-600' : 'text-slate-600'}>{f.due_date}</strong>
                          </span>
                          {f.completed_at && (
                            <span>• Completed: {String(f.completed_at).slice(0, 10)}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                      {waLink && !isCompleted && (
                        <a
                          href={waLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-xs transition active:scale-95"
                          title="Open WhatsApp message chat"
                        >
                          <Send className="w-3 h-3" />
                          <span>WhatsApp</span>
                        </a>
                      )}

                      <button
                        onClick={() => setFollowUpToDelete(f)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                        title="Delete follow-up reminder"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Tab: Customer Invoices */}
      {activeTab === 'invoices' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <h2 className="font-bold text-sm text-slate-900">
                Customer Invoices & Billing ({client.invoices?.length || 0})
              </h2>
              <p className="text-xs text-slate-500">
                Official invoices issued to {client.full_name} for visa and travel services
              </p>
            </div>
            <button
              onClick={() => {
                setInvoiceToEdit(null);
                setCreateInvoiceModalOpen(true);
              }}
              className="px-3.5 py-2 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Create Customer Invoice</span>
            </button>
          </div>

          {/* Quick Metrics Bar for Client's Billing */}
          {client.invoices && client.invoices.length > 0 && (
            (() => {
              const invs = client.invoices;
              const activeInvs = invs.filter(i => i.status !== 'Cancelled');
              const rawCur = invs[0]?.currency || 'MYR';
              const primaryCurrency = rawCur === 'MYR' ? 'RM' : rawCur;
              const totalBilled = activeInvs.reduce((acc, i) => acc + (Number(i.total_amount) || 0), 0);
              const totalPaid = invs.reduce((acc, i) => acc + (Number(i.paid_amount) || 0), 0);
              const balanceDue = activeInvs.reduce((acc, i) => acc + (Number(i.balance_due) || 0), 0);

              return (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs space-y-0.5">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Total Billed
                    </span>
                    <span className="text-lg font-black font-mono text-slate-900">
                      {primaryCurrency} {totalBilled.toFixed(2)}
                    </span>
                  </div>

                  <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs space-y-0.5">
                    <span className="text-[10px] font-bold text-emerald-600 uppercase tracking-wider block">
                      Amount Paid
                    </span>
                    <span className="text-lg font-black font-mono text-emerald-700">
                      {primaryCurrency} {totalPaid.toFixed(2)}
                    </span>
                  </div>

                  <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs space-y-0.5">
                    <span className="text-[10px] font-bold text-amber-600 uppercase tracking-wider block">
                      Balance Due
                    </span>
                    <span className={`text-lg font-black font-mono ${balanceDue > 0 ? 'text-amber-800' : 'text-slate-400'}`}>
                      {primaryCurrency} {balanceDue.toFixed(2)}
                    </span>
                  </div>
                </div>
              );
            })()
          )}

          {/* Invoices List / Table */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            {!client.invoices || client.invoices.length === 0 ? (
              <div className="p-12 text-center space-y-3">
                <div className="w-12 h-12 rounded-xl bg-sky-50 text-sky-700 flex items-center justify-center mx-auto border border-sky-100">
                  <Receipt className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <h3 className="font-bold text-sm text-slate-800">No Invoices Issued</h3>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto">
                    No invoices have been billed to {client.full_name} yet. Click below to generate an invoice.
                  </p>
                </div>
                <button
                  onClick={() => {
                    setInvoiceToEdit(null);
                    setCreateInvoiceModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-sky-700 hover:bg-sky-800 rounded-lg transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create Invoice</span>
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {client.invoices.map((inv) => (
                  <div
                    key={inv.id}
                    className="p-4 hover:bg-slate-50/70 transition flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-sky-800 text-sm">
                          {inv.invoice_number}
                        </span>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                            inv.status === 'Paid'
                              ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                              : inv.status === 'Partial'
                              ? 'bg-sky-100 text-sky-800 border-sky-200'
                              : inv.status === 'Pending'
                              ? 'bg-amber-100 text-amber-800 border-amber-200'
                              : 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {inv.status}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 flex items-center gap-2">
                        <span>Issued: <strong>{inv.issue_date}</strong></span>
                        {inv.items && inv.items.length > 0 && (
                          <>
                            <span>•</span>
                            <span>{inv.items.length} item{inv.items.length > 1 ? 's' : ''}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-6">
                      <div className="text-right">
                        <div className="text-sm font-bold font-mono text-slate-900">
                          {(!inv.currency || inv.currency === 'MYR' ? 'RM' : inv.currency)} {Number(inv.total_amount).toFixed(2)}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono">
                          Paid: <span className="text-emerald-700 font-medium">{(!inv.currency || inv.currency === 'MYR' ? 'RM' : inv.currency)} {Number(inv.paid_amount).toFixed(2)}</span> · Due: <span className={inv.balance_due > 0 ? 'text-amber-800 font-bold' : 'text-slate-500'}>{(!inv.currency || inv.currency === 'MYR' ? 'RM' : inv.currency)} {Number(inv.balance_due).toFixed(2)}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedInvoice(inv);
                            setDetailInvoiceModalOpen(true);
                          }}
                          title="View / Print Invoice"
                          className="px-2.5 py-1.5 text-xs font-semibold text-sky-700 hover:text-sky-900 bg-sky-50 hover:bg-sky-100 rounded-lg border border-sky-200 transition flex items-center gap-1"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setInvoiceToEdit(inv);
                            setCreateInvoiceModalOpen(true);
                          }}
                          title="Edit Invoice"
                          className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setInvoiceToDelete(inv);
                            setDeleteInvoiceModalOpen(true);
                          }}
                          title="Delete Invoice"
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab: Comments / Notes */}
      {activeTab === 'comments' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-5 space-y-4">
            <h2 className="font-bold text-sm text-slate-900">Add Internal Staff Note</h2>
            <form onSubmit={handleAddComment} className="flex gap-2">
              <input
                type="text"
                required
                value={commentMessage}
                onChange={(e) => setCommentMessage(e.target.value)}
                placeholder="Write internal note (e.g. 'Client will provide missing bank statement tomorrow')..."
                className="flex-1 px-4 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-600"
              />
              <button
                type="submit"
                disabled={submittingComment}
                className="px-4 py-2 bg-sky-700 hover:bg-sky-800 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition"
              >
                {submittingComment ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>Post Note</span>
              </button>
            </form>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-xs divide-y divide-slate-100 p-4">
            {commentActionError && (
              <div className="mb-3 pb-0 border-none">
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                  <span className="flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{commentActionError}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setCommentActionError(null)}
                    className="p-0.5 rounded hover:bg-rose-100 transition"
                    aria-label="Dismiss error"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
            {client.comments.length === 0 ? (
              <div className="p-8 text-center text-slate-400 text-xs">
                No internal notes left on this client profile yet.
              </div>
            ) : (
              client.comments.map((comm) => {
                const isEditing = editingCommentId === comm.id;
                const currentUser = api.getCurrentUser();
                const canModifyComment =
                  Boolean(currentUser) &&
                  (Number(comm.user_id) === Number(currentUser?.id) ||
                    currentUser?.role === 'super_admin' ||
                    currentUser?.role === 'admin');
                return (
                  <div key={comm.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-400 mb-1.5">
                      <span className="font-semibold text-slate-800">{comm.user_name}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span>{new Date(comm.created_at).toLocaleString()}</span>
                        {!isEditing && canModifyComment && (
                          <div className="flex items-center gap-1 ml-1">
                            <button
                              type="button"
                              onClick={() => handleStartEditComment(comm)}
                              title="Edit note"
                              aria-label="Edit note"
                              className="p-1 rounded-md text-slate-400 hover:text-sky-700 hover:bg-sky-50 transition"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setCommentToDelete({ id: comm.id, message: comm.message })}
                              title="Delete note"
                              aria-label="Delete note"
                              className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {isEditing ? (
                      <div className="space-y-2 mt-1">
                        <textarea
                          rows={3}
                          value={editingCommentText}
                          onChange={(e) => setEditingCommentText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              handleCancelEditComment();
                            } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                              handleSaveCommentEdit(comm.id);
                            }
                          }}
                          autoFocus
                          disabled={savingCommentEdit}
                          placeholder="Edit internal note..."
                          className="w-full px-3 py-2 border border-sky-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-600 resize-y"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={handleCancelEditComment}
                            disabled={savingCommentEdit}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-medium transition disabled:opacity-50"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveCommentEdit(comm.id)}
                            disabled={savingCommentEdit || !editingCommentText.trim()}
                            className="px-3 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 disabled:bg-slate-300 text-white text-xs font-semibold flex items-center gap-1.5 transition"
                          >
                            {savingCommentEdit ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            )}
                            <span>Save Changes</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-700 whitespace-pre-wrap">{comm.message}</p>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Tab: Activity Timeline */}
      {activeTab === 'activity' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-5 space-y-3">
          <h2 className="font-bold text-sm text-slate-900 mb-2">Audit & Activity Log</h2>
          <div className="divide-y divide-slate-100">
            {client.activity.length === 0 ? (
              <div className="p-8 text-center text-slate-400 text-xs">
                No activity records found.
              </div>
            ) : (
              client.activity.map((act) => (
                <div key={act.id} className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3 text-xs">
                  <div>
                    <span className="font-medium text-slate-900 block">{act.details}</span>
                    <span className="text-slate-400 text-[11px]">Logged by {act.user_name || 'Staff'}</span>
                  </div>
                  <span className="text-slate-400 shrink-0 text-[11px]">
                    {new Date(act.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} • {new Date(act.created_at).toLocaleDateString()}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Delete Client Confirm Modal */}
      <ConfirmDeleteModal
        isOpen={deleteConfirmOpen}
        title={`Delete Client ${client.full_name}?`}
        message={`Are you sure you want to permanently delete client profile ${client.full_name} (${client.client_id})? This will also remove all linked visa applications, internal tasks, and comments.`}
        confirmLabel="Delete Client Profile"
        loading={deletingClient}
        onConfirm={handleDeleteClient}
        onClose={() => setDeleteConfirmOpen(false)}
      />

      {/* Delete Application Confirm Modal */}
      <ConfirmDeleteModal
        isOpen={Boolean(appToDelete)}
        title={`Delete Application ${appToDelete?.application_id || ''}?`}
        message={`Are you sure you want to permanently delete application ${appToDelete?.application_id || ''} for ${client.full_name}? This will also remove linked tasks, comments, and audit history.`}
        confirmLabel="Delete Application"
        loading={deletingApp}
        onConfirm={handleDeleteApplication}
        onClose={() => setAppToDelete(null)}
      />

      {/* Delete Comment / Note Confirm Modal */}
      <ConfirmDeleteModal
        isOpen={Boolean(commentToDelete)}
        title="Delete Internal Note?"
        message={`Are you sure you want to permanently delete this note: "${
          commentToDelete?.message && commentToDelete.message.length > 100
            ? `${commentToDelete.message.slice(0, 100)}...`
            : commentToDelete?.message || ''
        }"?`}
        confirmLabel="Delete Note"
        loading={deletingComment}
        onConfirm={handleConfirmDeleteComment}
        onClose={() => setCommentToDelete(null)}
      />

      {/* Hotel Modals */}
      <NewHotelBookingModal
        isOpen={bookingModalOpen}
        onClose={() => setBookingModalOpen(false)}
        clientId={client.id}
        clientName={client.full_name}
        clients={[client]}
        hotels={hotelsList}
        onBookingCreated={() => {
          fetchClientData(true);
          if (onRefreshData) onRefreshData();
        }}
      />

      <HotelBookingDetailModal
        isOpen={bookingDetailModalOpen}
        onClose={() => {
          setBookingDetailModalOpen(false);
          setSelectedBookingForDetail(null);
          setOpenChangeHotelInProfile(false);
        }}
        booking={selectedBookingForDetail}
        hotels={hotelsList}
        initialOpenChangeHotel={openChangeHotelInProfile}
        onUpdated={() => {
          fetchClientData(true);
          if (onRefreshData) onRefreshData();
        }}
      />

      {client && (
        <CreateFollowUpModal
          isOpen={followUpModalOpen}
          onClose={() => setFollowUpModalOpen(false)}
          clients={[client]}
          users={usersList}
          preSelectedClientId={client.id}
          onSuccess={() => {
            fetchClientData(true);
            if (onRefreshData) onRefreshData();
          }}
        />
      )}

      {/* Customer Invoicing Modals */}
      {client && (
        <CreateInvoiceModal
          isOpen={createInvoiceModalOpen}
          onClose={() => {
            setCreateInvoiceModalOpen(false);
            setInvoiceToEdit(null);
          }}
          onInvoiceSaved={(saved) => {
            fetchClientData(true);
            if (onRefreshData) onRefreshData();
            setActiveTab('invoices');
            setSelectedInvoice(saved);
            setDetailInvoiceModalOpen(true);
          }}
          clients={[client]}
          initialClientId={client.id}
          invoiceToEdit={invoiceToEdit}
        />
      )}

      <InvoiceDetailModal
        isOpen={detailInvoiceModalOpen}
        onClose={() => {
          setDetailInvoiceModalOpen(false);
          setSelectedInvoice(null);
        }}
        invoice={selectedInvoice}
        onEditInvoice={(inv) => {
          setInvoiceToEdit(inv);
          setCreateInvoiceModalOpen(true);
        }}
        onDeleteInvoice={(invoiceId) => {
          const inv = client.invoices?.find(i => i.id === invoiceId) || selectedInvoice;
          if (inv) {
            setInvoiceToDelete(inv);
            setDeleteInvoiceModalOpen(true);
          }
        }}
        onInvoiceUpdated={(updated) => {
          setSelectedInvoice(updated);
          fetchClientData(true);
          if (onRefreshData) onRefreshData();
        }}
      />

      <ConfirmDeleteModal
        isOpen={deleteInvoiceModalOpen}
        title="Delete Customer Invoice"
        message={`Are you sure you want to delete invoice ${invoiceToDelete?.invoice_number}? This cannot be undone.`}
        confirmLabel="Delete Invoice"
        onConfirm={handleDeleteInvoice}
        onCancel={() => {
          setDeleteInvoiceModalOpen(false);
          setInvoiceToDelete(null);
        }}
        isLoading={deletingInvoice}
      />

      <ConfirmDeleteModal
        isOpen={Boolean(followUpToDelete)}
        title="Delete Follow-up Reminder?"
        message={`Are you sure you want to delete the reminder "${followUpToDelete?.title || ''}" for ${client.full_name}? This will also remove its linked task from the Calendar.`}
        confirmLabel="Delete Reminder"
        onConfirm={handleDeleteFollowUp}
        onClose={() => setFollowUpToDelete(null)}
        loading={deletingFollowUp}
      />
    </div>
  );
};
