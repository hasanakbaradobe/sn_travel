import React, { useState, useEffect, useMemo } from 'react';
import {
  Mail,
  Copy,
  Check,
  Send,
  RotateCcw,
  MessageCircle,
  AlertTriangle,
  Sparkles,
  Loader2,
  ChevronDown,
} from 'lucide-react';
import { ClientEmailTemplate, ClientProfileDetails } from '../types';
import { api } from '../services/api';
import {
  renderEmailTemplateForClient,
  buildSafeMailtoHref,
  buildSafeWhatsAppHref,
} from '../utils/emailTemplates';

interface ClientEmailTextPanelProps {
  client: ClientProfileDetails;
  defaultExpanded?: boolean;
}

export const ClientEmailTextPanel: React.FC<ClientEmailTextPanelProps> = ({
  client,
  defaultExpanded = false,
}) => {
  const [isExpanded, setIsExpanded] = useState<boolean>(defaultExpanded);
  const [templates, setTemplates] = useState<ClientEmailTemplate[]>([]);
  const [companyName, setCompanyName] = useState<string>('SN Travels Agency');
  const [loading, setLoading] = useState<boolean>(true);
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(null);
  const [editableSubject, setEditableSubject] = useState<string>('');
  const [editableBody, setEditableBody] = useState<string>('');
  const [isCustomEdited, setIsCustomEdited] = useState<boolean>(false);
  const [copiedMode, setCopiedMode] = useState<'body' | 'subject' | 'all' | null>(null);

  useEffect(() => {
    setIsExpanded(defaultExpanded);
  }, [client.id, defaultExpanded]);

  useEffect(() => {
    let active = true;
    const loadTemplates = async () => {
      setLoading(true);
      try {
        const [tpls, invSettings] = await Promise.all([
          api.getEmailTemplates(true).catch(() => []),
          api.getInvoiceSettings().catch(() => null),
        ]);
        if (!active) return;
        const list = Array.isArray(tpls) ? tpls : [];
        setTemplates(list);
        if (invSettings?.company_name) {
          setCompanyName(invSettings.company_name);
        }
        if (list.length > 0) {
          setSelectedTemplateId((prev) =>
            prev && list.some((t) => t.id === prev) ? prev : list[0].id
          );
        } else {
          setSelectedTemplateId(null);
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    loadTemplates();
    return () => {
      active = false;
    };
  }, [client.id]);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === selectedTemplateId) || templates[0] || null,
    [templates, selectedTemplateId]
  );

  const rendered = useMemo(() => {
    if (!selectedTemplate) {
      return { subject: '', body: '', missingFields: [] as string[] };
    }
    const subjRes = renderEmailTemplateForClient(selectedTemplate.subject || '', client, companyName);
    const bodyRes = renderEmailTemplateForClient(selectedTemplate.body || '', client, companyName);
    const missing = Array.from(new Set([...subjRes.missingFields, ...bodyRes.missingFields]));
    return {
      subject: subjRes.text,
      body: bodyRes.text,
      missingFields: missing,
    };
  }, [selectedTemplate, client, companyName]);

  // Reset rendered text whenever switching client or switching template
  useEffect(() => {
    setEditableSubject(rendered.subject);
    setEditableBody(rendered.body);
    setIsCustomEdited(false);
  }, [client.id, selectedTemplate?.id, rendered.subject, rendered.body]);

  const handleCopy = async (mode: 'body' | 'subject' | 'all') => {
    const content =
      mode === 'subject'
        ? editableSubject
        : mode === 'all'
        ? `${editableSubject ? `Subject: ${editableSubject}\n\n` : ''}${editableBody}`
        : editableBody;

    try {
      await navigator.clipboard.writeText(content);
      setCopiedMode(mode);
      setTimeout(() => setCopiedMode((curr) => (curr === mode ? null : curr)), 2000);
    } catch {
      // Fallback for restricted clipboard environments
      const el = document.createElement('textarea');
      el.value = content;
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      try {
        document.execCommand('copy');
        setCopiedMode(mode);
        setTimeout(() => setCopiedMode((curr) => (curr === mode ? null : curr)), 2000);
      } finally {
        document.body.removeChild(el);
      }
    }
  };

  const mailtoHref = buildSafeMailtoHref(client.email, editableSubject, editableBody);
  const whatsappHref = buildSafeWhatsAppHref(client.whatsapp || client.phone, editableBody);

  return (
    <div className="rounded-xl border border-indigo-200/80 overflow-hidden bg-white transition-all">
      <button
        type="button"
        onClick={() => setIsExpanded((prev) => !prev)}
        aria-expanded={isExpanded}
        className={`w-full px-4 py-2.5 bg-indigo-50/50 hover:bg-indigo-50/90 flex items-center justify-between gap-2 text-left transition cursor-pointer ${
          isExpanded ? 'border-b border-indigo-200/70' : ''
        }`}
      >
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <Mail className="w-4 h-4 text-indigo-600 shrink-0" />
          <h3 className="font-bold text-xs text-slate-800 uppercase tracking-wider">
            Personalized Client Email Text
            {!loading ? ` (${templates.length})` : ''}
          </h3>
          <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-white text-indigo-700 border border-indigo-200">
            <Sparkles className="w-3 h-3" />
            Auto-filled for {client.full_name}
          </span>
        </div>

        <span className="px-2.5 py-1 bg-white text-indigo-700 border border-indigo-200 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition shrink-0">
          <span>{isExpanded ? 'Minimize' : 'Expand'}</span>
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform duration-200 ${
              isExpanded ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>

      <div
        className={`grid transition-all duration-200 ease-in-out ${
          isExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
      >
        <div className="overflow-hidden">
          {loading ? (
            <div className="p-6 bg-slate-50 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
              <span>Loading email templates...</span>
            </div>
          ) : templates.length === 0 ? (
            <div className="p-5 text-center text-slate-400 text-xs">
              No active client email templates configured yet. Admins can create reusable email texts under Settings → Client Profile Fields.
            </div>
          ) : (
            <div className="bg-gradient-to-br from-indigo-50/30 via-white to-sky-50/30 p-4 space-y-3.5">
              {/* Template Selector Pills */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  {templates.map((tpl) => {
              const isSelected = selectedTemplate?.id === tpl.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => setSelectedTemplateId(tpl.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer border ${
                    isSelected
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300 hover:text-indigo-700'
                  }`}
                >
                  <span>{tpl.name}</span>
                  {tpl.category && (
                    <span
                      className={`text-[10px] px-1.5 py-0.2 rounded ${
                        isSelected ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {tpl.category}
                    </span>
                  )}
                </button>
                  );
                })}
                </div>
                <span className="text-[11px] text-slate-400">
                  Manage in Settings → Client Profile Fields
                </span>
              </div>

          {/* Missing Fields Notice (if any placeholder had empty value on this client) */}
          {rendered.missingFields.length > 0 && (
            <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span>
                Some template fields are currently empty for this client:{' '}
                <strong>{rendered.missingFields.join(', ')}</strong>. You can fill them in the profile or edit the text directly below.
              </span>
            </div>
          )}

          {/* Subject Line */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Email Subject
              </label>
              <button
                type="button"
                onClick={() => handleCopy('subject')}
                className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-900 flex items-center gap-1 cursor-pointer"
              >
                {copiedMode === 'subject' ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-600" />
                    <span className="text-emerald-700">Subject Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Copy Subject</span>
                  </>
                )}
              </button>
            </div>
            <input
              type="text"
              value={editableSubject}
              onChange={(e) => {
                setEditableSubject(e.target.value);
                setIsCustomEdited(true);
              }}
              placeholder="Email subject line..."
              className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
            />
          </div>

          {/* Personalized Email Body */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Email Message Text ({client.full_name} • {client.passport_number})
              </label>
              {isCustomEdited && (
                <button
                  type="button"
                  onClick={() => {
                    setEditableSubject(rendered.subject);
                    setEditableBody(rendered.body);
                    setIsCustomEdited(false);
                  }}
                  className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset to Template</span>
                </button>
              )}
            </div>
            <textarea
              rows={8}
              value={editableBody}
              onChange={(e) => {
                setEditableBody(e.target.value);
                setIsCustomEdited(true);
              }}
              className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 leading-relaxed whitespace-pre-wrap focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 resize-y"
            />
          </div>

          {/* Action Buttons Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleCopy('body')}
                className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition cursor-pointer"
              >
                {copiedMode === 'body' ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Copied Email Text!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Email Text</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleCopy('all')}
                className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
              >
                {copiedMode === 'all' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700">Copied All!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-slate-500" />
                    <span>Copy Subject + Text</span>
                  </>
                )}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <a
                href={mailtoHref}
                className="px-3.5 py-2 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition"
                title={
                  client.email
                    ? `Open email draft addressed to ${client.email}`
                    : 'Open email draft (client has no email address saved yet)'
                }
              >
                <Send className="w-3.5 h-3.5" />
                <span>{client.email ? `Email ${client.email}` : 'Open in Email App'}</span>
              </a>

              {whatsappHref && (
                <a
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold shadow-xs flex items-center gap-1.5 transition"
                  title="Send this personalized message via WhatsApp"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>WhatsApp</span>
                </a>
              )}
            </div>
          </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
