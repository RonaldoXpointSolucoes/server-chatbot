import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  X, CalendarClock, Clock, Send, Sparkles, CheckCircle2, AlertTriangle,
  Briefcase, User, Search, Trash2, Edit3, Zap, ChevronDown, ChevronUp,
  Calendar, MessageSquare, Loader2, ShieldCheck
} from 'lucide-react';
import { supabase } from '../../services/supabase';
import { useChatStore, getRealContactId } from '../../store/chatStore';
import {
  isWithinBusinessHours,
  adjustToNextBusinessHour,
  getSmartSchedulePresets,
  formatScheduledShortPtBr,
  formatScheduledCountdownPtBr,
  toDateInputStrings
} from '../../utils/scheduledMessagesUtils.mjs';

export interface ScheduledMessageRow {
  id: string;
  tenant_id: string;
  instance_id?: string | null;
  instance_name?: string | null;
  conversation_id?: string | null;
  contact_id?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  chat_jid: string;
  message_text: string;
  media_url?: string | null;
  media_type?: string | null;
  media_name?: string | null;
  scheduled_at: string;
  business_hours_only?: boolean;
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled';
  created_by?: string | null;
  sent_at?: string | null;
  error_message?: string | null;
  appointment_id?: string | null;
  created_at?: string;
}

export interface ScheduleTargetContact {
  id: string;
  contactId?: string;
  name: string;
  phone: string;
  whatsappJid: string;
  instanceId?: string | null;
  instanceName?: string | null;
}

interface ScheduleMessageModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId: string;
  initialContact?: ScheduleTargetContact | null;
  initialMessageText?: string;
  initialMedia?: { url: string; type: string; name?: string } | null;
  editingItem?: ScheduledMessageRow | null;
  onScheduledSuccess?: (row: ScheduledMessageRow) => void;
}

export const ScheduleMessageModal: React.FC<ScheduleMessageModalProps> = ({
  isOpen,
  onClose,
  tenantId,
  initialContact = null,
  initialMessageText = '',
  initialMedia = null,
  editingItem = null,
  onScheduledSuccess
}) => {
  const contacts = useChatStore((s) => s.contacts);
  const activeChannelFilter = useChatStore((s) => s.activeChannelFilter);
  const connectedInstanceName = useChatStore((s) => s.connectedInstanceName);
  const fetchAppointments = useChatStore((s) => s.fetchAppointments);

  const [selectedContact, setSelectedContact] = useState<ScheduleTargetContact | null>(null);
  const [isPickingContact, setIsPickingContact] = useState(false);
  const [contactSearch, setContactSearch] = useState('');
  const [dbContacts, setDbContacts] = useState<ScheduleTargetContact[]>([]);
  const [searchingDb, setSearchingDb] = useState(false);

  const [messageText, setMessageText] = useState('');
  const [dateStr, setDateStr] = useState('');
  const [timeStr, setTimeStr] = useState('');
  const [businessHoursOnly, setBusinessHoursOnly] = useState(true);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('next_business');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const presets = useMemo(() => getSmartSchedulePresets(new Date()), [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);

    if (editingItem) {
      setSelectedContact({
        id: editingItem.conversation_id || editingItem.contact_id || editingItem.chat_jid,
        contactId: editingItem.contact_id || undefined,
        name: editingItem.contact_name || editingItem.contact_phone || 'Contato',
        phone: editingItem.contact_phone || editingItem.chat_jid.replace(/@.*$/, ''),
        whatsappJid: editingItem.chat_jid,
        instanceId: editingItem.instance_id || null,
        instanceName: editingItem.instance_name || null
      });
      setIsPickingContact(false);
      setMessageText(editingItem.message_text || '');
      const dt = new Date(editingItem.scheduled_at);
      const { dateStr: d, timeStr: t } = toDateInputStrings(dt);
      setDateStr(d);
      setTimeStr(t);
      setBusinessHoursOnly(Boolean(editingItem.business_hours_only));
      setSelectedPresetId('custom');
      return;
    }

    setSelectedContact(initialContact || null);
    setIsPickingContact(!initialContact);
    setMessageText(initialMessageText || '');

    const defaultPreset = presets[0]?.date || adjustToNextBusinessHour(new Date());
    const { dateStr: d, timeStr: t } = toDateInputStrings(defaultPreset);
    setDateStr(d);
    setTimeStr(t);
    setBusinessHoursOnly(true);
    setSelectedPresetId(presets[0]?.id || 'next_business');
  }, [isOpen, initialContact, initialMessageText, editingItem, presets]);

  // Busca contatos no Supabase quando o operador pesquisa no seletor
  useEffect(() => {
    if (!isOpen || !isPickingContact || !tenantId) return;
    const term = contactSearch.trim();
    if (term.length < 2) {
      setDbContacts([]);
      return;
    }
    let cancelled = false;
    setSearchingDb(true);
    const timer = setTimeout(async () => {
      try {
        const { data } = await supabase
          .from('contacts')
          .select('id, name, phone_number')
          .eq('tenant_id', tenantId)
          .or(`name.ilike.%${term}%,phone_number.ilike.%${term}%`)
          .limit(20);
        if (cancelled || !data) return;
        const mapped: ScheduleTargetContact[] = data
          .filter((r) => r.phone_number)
          .map((r) => {
            const digits = String(r.phone_number || '').replace(/\D/g, '');
            return {
              id: r.id,
              contactId: r.id,
              name: r.name || digits,
              phone: digits,
              whatsappJid: digits.includes('@') ? digits : `${digits}@s.whatsapp.net`
            };
          });
        setDbContacts(mapped);
      } catch {
        // Silencioso
      } finally {
        if (!cancelled) setSearchingDb(false);
      }
    }, 280);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, isPickingContact, contactSearch, tenantId]);

  const combinedContactOptions = useMemo(() => {
    const term = contactSearch.trim().toLowerCase();
    const seenPhones = new Set<string>();
    const list: ScheduleTargetContact[] = [];

    for (const c of contacts) {
      if (c.isGroup) continue;
      const digits = String(c.phone || '').replace(/\D/g, '');
      if (!digits || seenPhones.has(digits)) continue;
      const nameStr = c.name || digits;
      if (term && !nameStr.toLowerCase().includes(term) && !digits.includes(term)) continue;
      seenPhones.add(digits);
      list.push({
        id: c.id,
        contactId: c.contact_id || getRealContactId(c.id),
        name: nameStr,
        phone: digits,
        whatsappJid: c.whatsapp_jid || `${digits}@s.whatsapp.net`,
        instanceId: c.instance_id || null,
        instanceName: c.instance_name || null
      });
      if (list.length >= 25) break;
    }

    for (const dbc of dbContacts) {
      const digits = String(dbc.phone || '').replace(/\D/g, '');
      if (!digits || seenPhones.has(digits)) continue;
      seenPhones.add(digits);
      list.push(dbc);
    }

    return list;
  }, [contacts, dbContacts, contactSearch]);

  const scheduledDateObj = useMemo(() => {
    if (!dateStr || !timeStr) return null;
    const d = new Date(`${dateStr}T${timeStr}:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }, [dateStr, timeStr]);

  const businessCheck = useMemo(() => {
    if (!scheduledDateObj) return null;
    return isWithinBusinessHours(scheduledDateObj);
  }, [scheduledDateObj]);

  const handleApplyPreset = (preset: { id: string; date: Date }) => {
    const { dateStr: d, timeStr: t } = toDateInputStrings(preset.date);
    setDateStr(d);
    setTimeStr(t);
    setSelectedPresetId(preset.id);
  };

  const handleAutoAdjustBusinessHour = () => {
    if (!scheduledDateObj) return;
    const adjusted = adjustToNextBusinessHour(scheduledDateObj);
    const { dateStr: d, timeStr: t } = toDateInputStrings(adjusted);
    setDateStr(d);
    setTimeStr(t);
    setSelectedPresetId('next_business');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !tenantId) return;
    setErrorMsg(null);

    if (!selectedContact) {
      setErrorMsg('Selecione o contato que receberá a mensagem agendada.');
      return;
    }
    const cleanText = messageText.trim();
    if (!cleanText) {
      setErrorMsg('Digite o conteúdo da mensagem que será enviada.');
      return;
    }
    if (!scheduledDateObj) {
      setErrorMsg('Informe uma data e horário válidos.');
      return;
    }

    let finalTargetDate = scheduledDateObj;
    if (businessHoursOnly && !isWithinBusinessHours(finalTargetDate).isBusinessHours) {
      finalTargetDate = adjustToNextBusinessHour(finalTargetDate);
    }

    if (finalTargetDate.getTime() <= Date.now() - 30000) {
      setErrorMsg('O horário de agendamento precisa estar no futuro.');
      return;
    }

    setSaving(true);
    try {
      // Resolve instance_id da conversa ou da caixa ativa da empresa
      let resolvedInstanceId = selectedContact.instanceId || null;
      const resolvedInstanceName =
        selectedContact.instanceName || activeChannelFilter || connectedInstanceName || null;

      const isUuid = (v?: string | null) =>
        Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));

      if (!isUuid(resolvedInstanceId)) {
        if (isUuid(resolvedInstanceName)) {
          resolvedInstanceId = resolvedInstanceName;
        } else {
          const { data: instRows } = await supabase
            .from('whatsapp_instances')
            .select('id, instance_name, display_name, status')
            .eq('tenant_id', tenantId);
          if (instRows && instRows.length > 0) {
            const match =
              instRows.find(
                (i) =>
                  i.id === resolvedInstanceName ||
                  i.instance_name === resolvedInstanceName ||
                  i.display_name === resolvedInstanceName
              ) ||
              instRows.find((i) => i.status === 'connected') ||
              instRows[0];
            resolvedInstanceId = match?.id || null;
          }
        }
      }

      const targetIso = finalTargetDate.toISOString();
      const endIso = new Date(finalTargetDate.getTime() + 30 * 60 * 1000).toISOString();
      const currentUserEmail =
        localStorage.getItem('current_user_email') ||
        sessionStorage.getItem('current_user_email') ||
        'Operador';

      const realContactUuid = isUuid(selectedContact.contactId)
        ? selectedContact.contactId
        : isUuid(getRealContactId(selectedContact.id))
          ? getRealContactId(selectedContact.id)
          : null;

      let appointmentId = editingItem?.appointment_id || null;
      try {
        if (appointmentId) {
          await supabase
            .from('appointments')
            .update({
              title: `💬 WhatsApp Agendado: ${selectedContact.name}`,
              notes: cleanText,
              start_time: targetIso,
              end_time: endIso,
              status: 'scheduled'
            })
            .eq('id', appointmentId);
        } else {
          const { data: apptData } = await supabase
            .from('appointments')
            .insert([
              {
                tenant_id: tenantId,
                contact_id: realContactUuid,
                title: `💬 WhatsApp Agendado: ${selectedContact.name}`,
                notes: cleanText,
                start_time: targetIso,
                end_time: endIso,
                status: 'scheduled',
                checklist_items: []
              }
            ])
            .select('id')
            .maybeSingle();
          if (apptData?.id) {
            appointmentId = apptData.id;
          }
        }
      } catch {
        // Caso appointments tenha restrição específica, não impede o agendamento da mensagem
      }

      const payload = {
        tenant_id: tenantId,
        instance_id: resolvedInstanceId,
        instance_name: resolvedInstanceName,
        conversation_id: selectedContact.id,
        contact_id: realContactUuid || selectedContact.id,
        contact_name: selectedContact.name,
        contact_phone: selectedContact.phone,
        chat_jid: selectedContact.whatsappJid,
        message_text: cleanText,
        media_url: initialMedia?.url || editingItem?.media_url || null,
        media_type: initialMedia?.type || editingItem?.media_type || null,
        media_name: initialMedia?.name || editingItem?.media_name || null,
        scheduled_at: targetIso,
        business_hours_only: businessHoursOnly,
        status: 'pending',
        created_by: currentUserEmail,
        appointment_id: appointmentId,
        updated_at: new Date().toISOString()
      };

      let savedRow: ScheduledMessageRow | null = null;
      if (editingItem?.id) {
        const { data, error } = await supabase
          .from('scheduled_messages')
          .update(payload)
          .eq('id', editingItem.id)
          .select('*')
          .single();
        if (error) throw error;
        savedRow = data as ScheduledMessageRow;
      } else {
        const { data, error } = await supabase
          .from('scheduled_messages')
          .insert([payload])
          .select('*')
          .single();
        if (error) throw error;
        savedRow = data as ScheduledMessageRow;
      }

      fetchAppointments();
      window.dispatchEvent(new CustomEvent('scheduled-messages-updated'));
      window.dispatchEvent(
        new CustomEvent('toast', {
          detail: {
            message: `📅 Mensagem agendada para ${formatScheduledShortPtBr(finalTargetDate)}!`,
            type: 'success',
            duration: 4500
          }
        })
      );

      if (savedRow) {
        onScheduledSuccess?.(savedRow);
      }
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível salvar o agendamento da mensagem.');
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100000] bg-black/75 backdrop-blur-md flex items-center justify-center p-3 sm:p-5 animate-in fade-in duration-200"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        className="w-full max-w-xl max-h-[92vh] bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 animate-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 dark:border-white/10 bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-indigo-500/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#00a884] to-teal-600 flex items-center justify-center text-white shadow-lg shadow-emerald-500/20 shrink-0">
              <CalendarClock size={20} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-black text-slate-900 dark:text-white truncate">
                {editingItem ? 'Editar Mensagem Agendada' : 'Agendar Envio de Mensagem WhatsApp'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Programe o disparo automático para o dia e horário ideais (ex: Horário Comercial)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4 custom-scrollbar">
          {errorMsg && (
            <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-200 text-xs flex items-start gap-2">
              <AlertTriangle size={15} className="text-rose-500 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* 1. Destinatário / Contato */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center justify-between">
              <span>1. Contato Destinatário</span>
              {selectedContact && !isPickingContact && (
                <button
                  type="button"
                  onClick={() => setIsPickingContact(true)}
                  className="text-[11px] font-bold text-[#00a884] hover:underline cursor-pointer"
                >
                  Trocar contato
                </button>
              )}
            </label>

            {selectedContact && !isPickingContact ? (
              <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-[#00a884] text-white font-black text-xs flex items-center justify-center shrink-0">
                    {selectedContact.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {selectedContact.name}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      WhatsApp: {selectedContact.phone}
                    </div>
                  </div>
                </div>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 shrink-0">
                  Selecionado
                </span>
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] p-3 space-y-2.5">
                <div className="relative">
                  <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={contactSearch}
                    onChange={(e) => setContactSearch(e.target.value)}
                    placeholder="Buscar contato por nome ou número de WhatsApp..."
                    className="w-full pl-9 pr-3 py-2 text-xs rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 outline-none focus:border-[#00a884]"
                  />
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1 custom-scrollbar">
                  {searchingDb && (
                    <div className="p-2 text-xs text-slate-400 flex items-center gap-2">
                      <Loader2 size={13} className="animate-spin text-[#00a884]" />
                      Buscando contatos...
                    </div>
                  )}
                  {combinedContactOptions.map((c) => (
                    <button
                      key={`${c.id}-${c.phone}`}
                      type="button"
                      onClick={() => {
                        setSelectedContact(c);
                        setIsPickingContact(false);
                      }}
                      className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#00a884]/15 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                          {c.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">{c.phone}</div>
                      </div>
                      <span className="text-[10px] font-bold text-[#00a884] shrink-0">Selecionar →</span>
                    </button>
                  ))}
                  {combinedContactOptions.length === 0 && !searchingDb && (
                    <div className="p-3 text-center text-xs text-slate-400">
                      Nenhum contato encontrado. Digite o nome ou telefone acima.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 2. Conteúdo da Mensagem */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center justify-between">
              <span>2. Mensagem que será enviada</span>
              <span className="text-[10px] font-normal text-slate-400">
                {messageText.length} caracteres
              </span>
            </label>
            <textarea
              rows={4}
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              placeholder="Digite a mensagem que será disparada automaticamente no horário agendado..."
              className="w-full p-3.5 text-sm rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 outline-none focus:border-[#00a884] resize-y text-slate-900 dark:text-slate-100 leading-relaxed"
            />
          </div>

          {/* 3. Atalhos Inteligentes de Horário Comercial */}
          <div className="space-y-2">
            <label className="text-[11px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Briefcase size={12} className="text-[#00a884]" />
              <span>3. Atalhos Rápidos (Foco em Horário Comercial)</span>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {presets.map((preset) => {
                const active = selectedPresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
                      active
                        ? 'bg-[#00a884]/15 border-[#00a884] text-slate-900 dark:text-white shadow-sm'
                        : 'bg-slate-50 dark:bg-[#182229] border-slate-200 dark:border-white/10 hover:border-[#00a884]/50 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold flex items-center gap-1.5 truncate">
                        {preset.id === 'next_business' && <Sparkles size={12} className="text-[#00a884] shrink-0" />}
                        <span className="truncate">{preset.label}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {preset.sublabel}
                      </div>
                    </div>
                    {preset.isBusinessBadge && (
                      <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/25 shrink-0">
                        Comercial
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. Escolha Personalizada de Dia e Hora */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Calendar size={13} className="text-[#00a884]" />
                Dia do Envio
              </label>
              <input
                type="date"
                value={dateStr}
                onChange={(e) => {
                  setDateStr(e.target.value);
                  setSelectedPresetId('custom');
                }}
                className="w-full px-3.5 py-2.5 text-xs font-bold rounded-xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 outline-none focus:border-[#00a884]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Clock size={13} className="text-[#00a884]" />
                Hora do Disparo
              </label>
              <input
                type="time"
                value={timeStr}
                onChange={(e) => {
                  setTimeStr(e.target.value);
                  setSelectedPresetId('custom');
                }}
                className="w-full px-3.5 py-2.5 text-xs font-bold rounded-xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 outline-none focus:border-[#00a884]"
              />
            </div>
          </div>

          {/* 5. Proteção de Horário Comercial */}
          <div className="rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ShieldCheck size={17} className="text-[#00a884] shrink-0" />
                <div>
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    Garantir envio apenas em Horário Comercial (Seg–Sex, 08h às 18h)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Se o horário cair à noite ou no fim de semana, ajusta automaticamente para 08:30 do próximo dia útil.
                  </div>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={businessHoursOnly}
                onClick={() => setBusinessHoursOnly(!businessHoursOnly)}
                className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
                  businessHoursOnly ? 'bg-[#00a884]' : 'bg-slate-300 dark:bg-white/20'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-white shadow-md transition-transform ${
                    businessHoursOnly ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {scheduledDateObj && businessCheck && !businessCheck.isBusinessHours && (
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-700 dark:text-amber-200">
                <div className="flex items-center gap-2">
                  <AlertTriangle size={14} className="text-amber-500 shrink-0" />
                  <span>
                    <strong>{businessCheck.reason}.</strong>{' '}
                    {businessHoursOnly
                      ? `Ao salvar, será ajustado para ${formatScheduledShortPtBr(adjustToNextBusinessHour(scheduledDateObj))}.`
                      : 'O cliente receberá fora do horário comercial.'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleAutoAdjustBusinessHour}
                  className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px] shrink-0 cursor-pointer"
                >
                  Ajustar p/ 08:30 útil
                </button>
              </div>
            )}

            {scheduledDateObj && (
              <div className="pt-1 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 border-t border-slate-200/70 dark:border-white/5">
                <span className="font-medium">Resumo do disparo:</span>
                <span className="font-black text-[#00a884]">
                  {formatScheduledShortPtBr(
                    businessHoursOnly && businessCheck && !businessCheck.isBusinessHours
                      ? adjustToNextBusinessHour(scheduledDateObj)
                      : scheduledDateObj
                  )}{' '}
                  ({formatScheduledCountdownPtBr(
                    businessHoursOnly && businessCheck && !businessCheck.isBusinessHours
                      ? adjustToNextBusinessHour(scheduledDateObj)
                      : scheduledDateObj
                  )})
                </span>
              </div>
            )}
          </div>

          {/* Footer Buttons */}
          <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-100 dark:border-white/10">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-700 dark:text-slate-300 font-bold text-xs transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#00a884] to-teal-600 hover:from-[#008f6f] hover:to-teal-500 text-white font-black text-xs flex items-center gap-2 shadow-lg shadow-emerald-500/20 transition-all disabled:opacity-50 cursor-pointer"
            >
              {saving ? <Loader2 size={15} className="animate-spin" /> : <CalendarClock size={15} />}
              <span>{editingItem ? 'Salvar Alterações' : 'Confirmar Agendamento'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};

interface ContactScheduledMessagesBarProps {
  tenantId: string;
  contactId: string;
  contactPhone?: string;
  onEditScheduled: (item: ScheduledMessageRow) => void;
  onOpenNewSchedule: () => void;
}

export const ContactScheduledMessagesBar: React.FC<ContactScheduledMessagesBarProps> = ({
  tenantId,
  contactId,
  contactPhone,
  onEditScheduled,
  onOpenNewSchedule
}) => {
  const [items, setItems] = useState<ScheduledMessageRow[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadPendingForContact = useCallback(async () => {
    if (!tenantId || !contactId) {
      setItems([]);
      return;
    }
    try {
      const realId = getRealContactId(contactId);
      const cleanPhone = String(contactPhone || '').replace(/\D/g, '');
      const { data } = await supabase
        .from('scheduled_messages')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('status', 'pending')
        .order('scheduled_at', { ascending: true });

      if (!data) {
        setItems([]);
        return;
      }

      const filtered = (data as ScheduledMessageRow[]).filter((row) => {
        if (row.conversation_id === contactId || row.contact_id === contactId || row.contact_id === realId) {
          return true;
        }
        if (cleanPhone && row.contact_phone && String(row.contact_phone).replace(/\D/g, '') === cleanPhone) {
          return true;
        }
        return false;
      });
      setItems(filtered);
    } catch {
      // Silencioso
    }
  }, [tenantId, contactId, contactPhone]);

  useEffect(() => {
    loadPendingForContact();
    const handler = () => loadPendingForContact();
    window.addEventListener('scheduled-messages-updated', handler);
    return () => window.removeEventListener('scheduled-messages-updated', handler);
  }, [loadPendingForContact]);

  const handleSendNow = async (item: ScheduledMessageRow) => {
    if (busyId) return;
    setBusyId(item.id);
    try {
      await supabase
        .from('scheduled_messages')
        .update({
          scheduled_at: new Date(Date.now() - 1000).toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq('id', item.id);
      window.dispatchEvent(new CustomEvent('scheduled-messages-trigger-check'));
      setTimeout(loadPendingForContact, 1200);
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (item: ScheduledMessageRow) => {
    if (busyId) return;
    setBusyId(item.id);
    try {
      await supabase
        .from('scheduled_messages')
        .update({
          status: 'cancelled',
          updated_at: new Date().toISOString()
        })
        .eq('id', item.id);
      if (item.appointment_id) {
        await supabase.from('appointments').delete().eq('id', item.appointment_id);
        useChatStore.getState().fetchAppointments();
      }
      window.dispatchEvent(new CustomEvent('scheduled-messages-updated'));
      window.dispatchEvent(
        new CustomEvent('toast', {
          detail: { message: 'Agendamento cancelado.', type: 'info', duration: 3000 }
        })
      );
      await loadPendingForContact();
    } finally {
      setBusyId(null);
    }
  };

  if (items.length === 0) return null;

  const nextItem = items[0];

  return (
    <div className="mx-3 mb-2 rounded-2xl bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-indigo-500/10 border border-emerald-500/30 dark:border-emerald-500/25 shadow-sm overflow-hidden animate-in fade-in slide-in-from-bottom-2 duration-200">
      <div className="px-3.5 py-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
        >
          <span className="w-6 h-6 rounded-lg bg-[#00a884] text-white flex items-center justify-center shrink-0 shadow-xs">
            <CalendarClock size={13} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100 truncate">
              {items.length === 1
                ? `1 mensagem agendada para ${formatScheduledShortPtBr(nextItem.scheduled_at)}`
                : `${items.length} mensagens agendadas • Próxima: ${formatScheduledShortPtBr(nextItem.scheduled_at)}`}
              <span className="ml-1.5 text-[10px] font-bold text-[#00a884]">
                ({formatScheduledCountdownPtBr(nextItem.scheduled_at)})
              </span>
            </div>
            {!expanded && (
              <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                “{nextItem.message_text}”
              </div>
            )}
          </div>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {!expanded && items.length === 1 && (
            <>
              <button
                type="button"
                onClick={() => handleSendNow(nextItem)}
                disabled={busyId === nextItem.id}
                className="px-2 py-1 rounded-lg bg-[#00a884] hover:bg-[#008f6f] text-white font-bold text-[10px] flex items-center gap-1 transition-colors cursor-pointer"
                title="Disparar mensagem agora mesmo"
              >
                <Zap size={11} />
                Enviar Agora
              </button>
              <button
                type="button"
                onClick={() => onEditScheduled(nextItem)}
                className="p-1.5 rounded-lg bg-black/5 dark:bg-white/10 hover:bg-black/10 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                title="Editar data/hora ou texto"
              >
                <Edit3 size={12} />
              </button>
              <button
                type="button"
                onClick={() => handleCancel(nextItem)}
                disabled={busyId === nextItem.id}
                className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 transition-colors cursor-pointer"
                title="Cancelar agendamento"
              >
                <Trash2 size={12} />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 dark:text-slate-300 cursor-pointer"
            title={expanded ? 'Recolher' : 'Ver detalhes'}
          >
            {expanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="px-3.5 pb-2.5 pt-1 border-t border-emerald-500/20 space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar">
          {items.map((item) => (
            <div
              key={item.id}
              className="p-2.5 rounded-xl bg-white/80 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-white/10 flex items-start justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-black text-[#00a884]">
                    📅 {formatScheduledShortPtBr(item.scheduled_at)}
                  </span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                    {formatScheduledCountdownPtBr(item.scheduled_at)}
                  </span>
                  {item.business_hours_only && (
                    <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
                      Horário Comercial
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-200 mt-1 whitespace-pre-wrap line-clamp-2">
                  {item.message_text}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => handleSendNow(item)}
                  disabled={busyId === item.id}
                  className="px-2 py-1 rounded-lg bg-[#00a884] hover:bg-[#008f6f] text-white font-bold text-[10px] flex items-center gap-1 cursor-pointer"
                >
                  <Zap size={11} />
                  Agora
                </button>
                <button
                  type="button"
                  onClick={() => onEditScheduled(item)}
                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-white/10 hover:bg-slate-200 text-slate-700 dark:text-slate-200 cursor-pointer"
                  title="Editar"
                >
                  <Edit3 size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => handleCancel(item)}
                  disabled={busyId === item.id}
                  className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 cursor-pointer"
                  title="Cancelar"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
          <div className="pt-1 flex justify-end">
            <button
              type="button"
              onClick={onOpenNewSchedule}
              className="text-[11px] font-bold text-[#00a884] hover:underline cursor-pointer"
            >
              + Agendar outra mensagem para este contato
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
