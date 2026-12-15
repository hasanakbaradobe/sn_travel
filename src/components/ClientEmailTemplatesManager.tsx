import React, { useState, useRef } from 'react';
import {
  Mail,
  Plus,
  Edit2,
  Trash2,
  Copy,
  ToggleLeft,
  ToggleRight,
  X,
  Eye,
  Sparkles,
  Loader2,
  AlertCircle,
  Check,
} from 'lucide-react';
import { ClientEmailTemplate, CustomField } from '../types';
import { api } from '../services/api';
import {
  EMAIL_TEMPLATE_CATEGORIES,
  STANDARD_EMAIL_VARIABLES,
  buildCustomFieldVariables,
  renderSampleEmailPreview,
} from '../utils/emailTemplates';

interface ClientEmailTemplatesManagerProps {
  templates: ClientEmailTemplate[];
  customFields: CustomField[];
  companyName?: string;
  canManage: boolean;
  onTemplatesChanged: () => void;
  onFeedback: (msg: string) => void;
}

export const ClientEmailTemplatesManager: React.FC<ClientEmailTemplatesManagerProps> = ({
  templates,
  customFields,
  companyName = 'SN Travels Agency',
  canManage,
  onTemplatesChanged,
  onFeedback,
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<ClientEmailTemplate | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('General');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [isActive, setIsActive] = useState(1);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [activeField, setActiveField] = useState<'subject' | 'body'>('body');
  const [deleteTarget, setDeleteTarget] = useState<ClientEmailTemplate | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);

  const subjectInputRef = useRef<HTMLInputElement | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const clientVars = STANDARD_EMAIL_VARIABLES.filter((v) => v.group === 'client');
  const visaVars = STANDARD_EMAIL_VARIABLES.filter((v) => v.group === 'visa');
  const customVars = buildCustomFieldVariables(customFields);

  const openCreateModal = () => {
    setEditingTemplate(null);
    setName('');
    setCategory('General');
    setSubject('Update for {{client_name}} — Passport {{passport_number}}');
    setBody(
      `Dear {{client_name}},\n\nThis is regarding your file (Client ID: {{client_id}}, Passport No: {{passport_number}}).\n\n\n\nBest regards,\n{{company_name}}`
    );
    setIsActive(1);
    setFormError(null);
    setActiveField('body');
    setModalOpen(true);
  };

  const openEditModal = (tpl: ClientEmailTemplate) => {
    setEditingTemplate(tpl);
    setName(tpl.name);
    setCategory(tpl.category || 'General');
    setSubject(tpl.subject || '');
    setBody(tpl.body || '');
    setIsActive(Number(tpl.is_active) === 1 ? 1 : 0);
    setFormError(null);
    setActiveField('body');
    setModalOpen(true);
  };

  const handleDuplicate = (tpl: ClientEmailTemplate) => {
    setEditingTemplate(null);
    setName(`${tpl.name} (Copy)`);
    setCategory(tpl.category || 'General');
    setSubject(tpl.subject || '');
    setBody(tpl.body || '');
    setIsActive(1);
    setFormError(null);
    setActiveField('body');
    setModalOpen(true);
  };

  const insertVariableAtCursor = (token: string) => {
    if (activeField === 'subject' && subjectInputRef.current) {
      const el = subjectInputRef.current;
      const start = el.selectionStart ?? subject.length;
      const end = el.selectionEnd ?? subject.length;
      const next = subject.slice(0, start) + token + subject.slice(end);
      setSubject(next);
      requestAnimationFrame(() => {
        el.focus();
        const pos = start + token.length;
        el.setSelectionRange(pos, pos);
      });
    } else if (bodyTextareaRef.current) {
      const el = bodyTextareaRef.current;
      const start = el.selectionStart ?? body.length;
      const end = el.selectionEnd ?? body.length;
      const next = body.slice(0, start) + token + body.slice(end);
      setBody(next);
      requestAnimationFrame(() => {
        el.focus();
        const pos = start + token.length;
        el.setSelectionRange(pos, pos);
      });
    } else {
      setBody((prev) => prev + token);
    }

    setCopiedToken(token);
    setTimeout(() => setCopiedToken((curr) => (curr === token ? null : curr)), 900);
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError('Please enter a template name.');
      return;
    }
    if (!body.trim()) {
      setFormError('Please enter the email message text.');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (editingTemplate) {
        await api.updateEmailTemplate(editingTemplate.id, {
          name: name.trim(),
          category,
          subject: subject.trim(),
          body,
          is_active: isActive,
        });
        onFeedback(`Updated email template "${name.trim()}"`);
      } else {
        await api.createEmailTemplate({
          name: name.trim(),
          category,
          subject: subject.trim(),
          body,
          is_active: isActive,
        });
        onFeedback(`Created email template "${name.trim()}"`);
      }
      setModalOpen(false);
      onTemplatesChanged();
    } catch (err: any) {
      setFormError(err?.message || 'Failed to save email template. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (tpl: ClientEmailTemplate) => {
    try {
      await api.updateEmailTemplate(tpl.id, {
        is_active: Number(tpl.is_active) === 1 ? 0 : 1,
      });
      onFeedback(
        Number(tpl.is_active) === 1
          ? `"${tpl.name}" hidden from client profiles`
          : `"${tpl.name}" enabled on client profiles`
      );
      onTemplatesChanged();
    } catch (err: any) {
      onFeedback(err?.message || 'Failed to update template status');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteEmailTemplate(deleteTarget.id);
      onFeedback(`Deleted email template "${deleteTarget.name}"`);
      setDeleteTarget(null);
      onTemplatesChanged();
    } catch (err: any) {
      onFeedback(err?.message || 'Failed to delete email template');
    } finally {
      setDeleting(false);
    }
  };

  const previewSubject = renderSampleEmailPreview(subject, customFields, companyName);
  const previewBody = renderSampleEmailPreview(body, customFields, companyName);

  return (
    <div className="space-y-4 pt-4 border-t border-slate-200">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-indigo-50/70 p-4 rounded-xl border border-indigo-200/80">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs mt-0.5">
            <Mail className="w-4 h-4" />
          </div>
          <div>
            <h3 className="font-bold text-sm text-indigo-950 flex items-center gap-2">
              <span>Client Email Text Templates (Auto-Filled Per Client)</span>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200">
                {templates.filter((t) => Number(t.is_active) === 1).length} Active
              </span>
            </h3>
            <p className="text-xs text-indigo-900/80 mt-0.5">
              Create reusable email texts with dynamic placeholders like <code className="bg-white/80 px-1 py-0.5 rounded font-mono text-[11px] text-indigo-900">{'{{client_name}}'}</code> and <code className="bg-white/80 px-1 py-0.5 rounded font-mono text-[11px] text-indigo-900">{'{{passport_number}}'}</code>. Each client profile automatically displays the text filled with that client&apos;s exact details.
            </p>
          </div>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={openCreateModal}
            className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition self-start sm:self-auto shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Email Text</span>
          </button>
        )}
      </div>

      {/* Saved Templates List */}
      {templates.length === 0 ? (
        <div className="bg-white rounded-xl border border-dashed border-slate-300 p-8 text-center space-y-2">
          <Mail className="w-8 h-8 text-slate-300 mx-auto" />
          <p className="text-sm font-semibold text-slate-700">No client email templates created yet</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Create email templates with client name, passport number, visa status, and custom fields so staff can copy or send personalized emails directly from every client profile.
          </p>
          {canManage && (
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Your First Email Text</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {templates.map((tpl) => {
            const active = Number(tpl.is_active) === 1;
            return (
              <div
                key={tpl.id}
                className={`bg-white rounded-xl border shadow-xs p-4 flex flex-col justify-between gap-3 transition ${
                  active ? 'border-slate-200 hover:border-indigo-300' : 'border-slate-200/70 opacity-70 bg-slate-50/50'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="font-bold text-sm text-slate-900 truncate">{tpl.name}</h4>
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-100">
                          {tpl.category || 'General'}
                        </span>
                        {active ? (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700">
                            Shown on Profiles
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-500">
                            Hidden
                          </span>
                        )}
                      </div>
                      {tpl.subject && (
                        <p className="text-xs text-slate-600 mt-1 truncate">
                          <span className="font-semibold text-slate-500">Subject:</span> {tpl.subject}
                        </p>
                      )}
                    </div>

                    {canManage && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleActive(tpl)}
                          className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                          title={active ? 'Hide from Client Profiles' : 'Show on Client Profiles'}
                        >
                          {active ? (
                            <ToggleRight className="w-5 h-5 text-emerald-600" />
                          ) : (
                            <ToggleLeft className="w-5 h-5 text-slate-400" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(tpl)}
                          className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition cursor-pointer"
                          title="Edit Template"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDuplicate(tpl)}
                          className="p-1.5 text-slate-400 hover:text-sky-600 hover:bg-sky-50 rounded-lg transition cursor-pointer"
                          title="Duplicate Template"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(tpl)}
                          className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition cursor-pointer"
                          title="Delete Template"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 text-xs text-slate-700 font-mono whitespace-pre-wrap line-clamp-4 leading-relaxed">
                    {tpl.body}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Email Template Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 cursor-pointer"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !saving) setModalOpen(false);
          }}
        >
          <div
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs"
            onMouseDown={() => {
              if (!saving) setModalOpen(false);
            }}
          />
          <div
            className="relative bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-4xl w-full max-h-[92vh] overflow-y-auto p-6 space-y-5 animate-in fade-in zoom-in-95 cursor-default"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center">
                  <Mail className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-bold text-base text-slate-900">
                    {editingTemplate ? 'Edit Client Email Template' : 'Create Client Email Template'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Click any variable below to insert dynamic client details into the subject or email message.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !saving && setModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleSaveTemplate} className="space-y-4">
              {/* Name & Category Row */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Template Title <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Visa Approval Notice / Document Request"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Category
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                  >
                    {EMAIL_TEMPLATE_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Clickable Dynamic Variables Picker */}
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Insert Client Details into {activeField === 'subject' ? 'Subject Line' : 'Email Text'}</span>
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Click a button to insert at cursor
                  </span>
                </div>

                {/* Group 1: Client Details */}
                <div className="space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Client Information
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {clientVars.map((v) => (
                      <button
                        key={v.key}
                        type="button"
                        onClick={() => insertVariableAtCursor(v.token)}
                        className="px-2 py-1 rounded-md text-[11px] font-semibold bg-white hover:bg-indigo-50 text-slate-700 hover:text-indigo-800 border border-slate-200 hover:border-indigo-300 transition flex items-center gap-1 cursor-pointer"
                        title={`Inserts ${v.token}`}
                      >
                        {copiedToken === v.token ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Plus className="w-3 h-3 text-indigo-500" />
                        )}
                        <span>{v.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Group 2: Visa, Hotel & Agency */}
                <div className="space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Visa, Hotel &amp; Agency
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {visaVars.map((v) => (
                      <button
                        key={v.key}
                        type="button"
                        onClick={() => insertVariableAtCursor(v.token)}
                        className="px-2 py-1 rounded-md text-[11px] font-semibold bg-white hover:bg-sky-50 text-slate-700 hover:text-sky-800 border border-slate-200 hover:border-sky-300 transition flex items-center gap-1 cursor-pointer"
                        title={`Inserts ${v.token}`}
                      >
                        {copiedToken === v.token ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Plus className="w-3 h-3 text-sky-500" />
                        )}
                        <span>{v.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Group 3: Active Custom Client Fields */}
                {customVars.length > 0 && (
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Your Custom Client Fields
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {customVars.map((v) => (
                        <button
                          key={v.key}
                          type="button"
                          onClick={() => insertVariableAtCursor(v.token)}
                          className="px-2 py-1 rounded-md text-[11px] font-semibold bg-amber-50/70 hover:bg-amber-100 text-amber-900 border border-amber-200 transition flex items-center gap-1 cursor-pointer"
                          title={`Inserts ${v.token}`}
                        >
                          {copiedToken === v.token ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Plus className="w-3 h-3 text-amber-600" />
                          )}
                          <span>{v.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Editor + Live Preview Side-by-Side */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Email Subject Line
                    </label>
                    <input
                      ref={subjectInputRef}
                      type="text"
                      value={subject}
                      onFocus={() => setActiveField('subject')}
                      onChange={(e) => setSubject(e.target.value)}
                      placeholder="e.g. China Visa Update — {{client_name}} ({{passport_number}})"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Email Body Text <span className="text-red-500">*</span>
                    </label>
                    <textarea
                      ref={bodyTextareaRef}
                      required
                      rows={11}
                      value={body}
                      onFocus={() => setActiveField('body')}
                      onChange={(e) => setBody(e.target.value)}
                      placeholder="Write your email template here and click variables above to auto-fill client details..."
                      className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-xs font-mono text-slate-900 leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 resize-y"
                    />
                  </div>
                </div>

                {/* Live Sample Preview */}
                <div className="bg-slate-50/90 border border-slate-200 rounded-xl p-4 flex flex-col space-y-2.5">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                    <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                      <Eye className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Live Preview (Sample Client)</span>
                    </span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">
                      Auto-Personalizes Per Client
                    </span>
                  </div>
                  <div className="text-xs space-y-1">
                    <div className="text-slate-500">
                      <span className="font-semibold">Subject:</span>{' '}
                      <span className="text-slate-900 font-semibold">
                        {previewSubject || '(No subject)'}
                      </span>
                    </div>
                  </div>
                  <div className="flex-1 bg-white border border-slate-200 rounded-lg p-3 text-xs text-slate-800 whitespace-pre-wrap leading-relaxed overflow-y-auto max-h-[260px]">
                    {previewBody || 'Your personalized email preview will appear here...'}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-slate-100 flex-wrap gap-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isActive === 1}
                    onChange={(e) => setIsActive(e.target.checked ? 1 : 0)}
                    className="rounded text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>Active — display this email text on all Client Profiles</span>
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setModalOpen(false)}
                    className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{editingTemplate ? 'Save Changes' : 'Save Email Template'}</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 cursor-pointer"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !deleting) setDeleteTarget(null);
          }}
        >
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs" />
          <div
            className="relative bg-white rounded-2xl shadow-xl border border-slate-200 max-w-sm w-full p-5 space-y-4 cursor-default"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <h4 className="font-bold text-sm text-slate-900">Delete Email Template?</h4>
            <p className="text-xs text-slate-600">
              Are you sure you want to delete <strong>{deleteTarget.name}</strong>? It will no longer appear on client profiles.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-4 py-1.5 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
