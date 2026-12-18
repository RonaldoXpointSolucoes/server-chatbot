import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { AlertCircle, AlertTriangle, Edit2, Trash2, X, User, Users, Phone, Mail, FileText, MapPin, Search, Loader2, ShieldAlert, UserMinus, CheckCircle2, Tag, Check, Clock, CalendarDays, MessageSquare, MessageSquarePlus, Building2, Copy, Building, CircleDollarSign, ExternalLink, CalendarClock, RefreshCw, Pencil, ChevronDown, ChevronUp, Plus, BrainCircuit, FolderCheck, Frown, Smile, Activity, TrendingUp, MoreVertical, Inbox, Ticket, Sparkles, CheckSquare, History, LayoutGrid, Star, ShoppingBag, Utensils, Truck, ShieldCheck, Award } from 'lucide-react';
import { useChatStore } from '../store/chatStore';
import { cn } from '../lib/utils';
import { formatDocumentNumber } from '../utils/format';
import { geminiService, sanitizeChecklistItems } from '../services/geminiService';
import { isContactDefinitivelyPaused, shouldPreserveHumanAiPauseOnResolve } from '../utils/aiPause.mjs';
import { shouldResetModalForm } from '../utils/realtimeEditStability.mjs';
import { CustomerProfile360, computeClientLoyaltySummary, syncContactProfile360 } from '../utils/customerProfileSync';

interface BaseModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface RenameModalProps {
  isOpen: boolean;
  onClose: () => void;
  contactData: any;
  onSave: (payload: any) => Promise<void> | void;
}

export function RenameModal({ isOpen, onClose, contactData, onSave }: RenameModalProps) {
  const [formData, setFormData] = useState({
    name: '',
    fantasy_name: '',
    document_type: 'contato',
    document_number: '',
    cep: '',
    address_neighborhood: '',
    address_city: '',
    address_state: '',
    notes: '',
    email: '',
    address_street: '',
    address_number: '',
    latitude: '',
    longitude: '',
    phone: '',
    bot_status: 'active',
    company_ids: [] as string[],
    tags: [] as string[],
    addresses: [] as any[],
    id_gastro_food: '',
    customer_profile: {} as CustomerProfile360
  });

  const [companies, setCompanies] = useState<any[]>([]);
  
  const [isSearchingDoc, setIsSearchingDoc] = useState(false);
  const [docFeedback, setDocFeedback] = useState<string | null>(null);
  const [isSearchingCep, setIsSearchingCep] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isSyncingProfile, setIsSyncingProfile] = useState(false);
  const [newPrepPreference, setNewPrepPreference] = useState('');
  const [newFavoriteItem, setNewFavoriteItem] = useState('');

  const [isCompanySearchOpen, setIsCompanySearchOpen] = useState(false);
  const [companySearchQuery, setCompanySearchQuery] = useState('');

  const [isGroupSearchOpen, setIsGroupSearchOpen] = useState(false);
  const [groupSearchQuery, setGroupSearchQuery] = useState('');
  const [isLinksSectionOpen, setIsLinksSectionOpen] = useState(true);
  const [activeAddressIndex, setActiveAddressIndex] = useState(0);
  const [isAdvancedLocationOpen, setIsAdvancedLocationOpen] = useState(false);

  const contactGroups = useChatStore(state => state.tenantInfo?.settings?.contactGroups) || [];
  const wasOpenRef = useRef(false);
  const lastTargetKeyRef = useRef<string | null>(null);
  const contactTargetKey = contactData?.id || '__new__';

  React.useEffect(() => {
    const shouldInit = shouldResetModalForm({
      wasOpen: wasOpenRef.current,
      isOpen,
      prevTargetKey: lastTargetKeyRef.current,
      nextTargetKey: contactTargetKey
    });
    wasOpenRef.current = isOpen;
    if (!isOpen) {
      lastTargetKeyRef.current = null;
      return;
    }
    if (!shouldInit || !contactData) return;
    lastTargetKeyRef.current = contactTargetKey;

    if (contactData && isOpen) {
      let initialAddresses = [] as any[];
      if (Array.isArray(contactData.addresses) && contactData.addresses.length > 0) {
        initialAddresses = contactData.addresses.map((addr: any, idx: number) => ({
          label: addr.label || (idx === 0 ? 'Principal' : `Endereço ${idx + 1}`),
          id_endereco: addr.id_endereco || addr.IdEndereco || '',
          cep: addr.cep || '',
          street: addr.street || addr.address_street || '',
          number: addr.number || addr.address_number || '',
          neighborhood: addr.neighborhood || addr.address_neighborhood || '',
          city: addr.city || addr.address_city || '',
          state: addr.state || addr.address_state || '',
          latitude: addr.latitude || '',
          longitude: addr.longitude || '',
          apartment: addr.apartment || addr.ap || '',
          block: addr.block || '',
          reference: addr.reference || '',
          Distancia: addr.Distancia || addr.distancia || '',
          Tempo: addr.Tempo || addr.tempo || ''
        }));
      } else {
        initialAddresses = [{
          label: 'Principal',
          id_endereco: '',
          cep: contactData.cep || '',
          street: contactData.address_street || '',
          number: contactData.address_number || '',
          neighborhood: contactData.address_neighborhood || '',
          city: contactData.address_city || '',
          state: contactData.address_state || '',
          latitude: contactData.latitude || '',
          longitude: contactData.longitude || '',
          apartment: contactData.ap || contactData.apartment || '',
          block: contactData.block || '',
          reference: contactData.reference || '',
          Distancia: contactData.Distancia || contactData.distancia || '',
          Tempo: contactData.Tempo || contactData.tempo || ''
        }];
      }

      setFormData({
        name: contactData.custom_name || contactData.name || '',
        fantasy_name: contactData.fantasy_name || '',
        document_type: (() => {
          if (contactData.document_type) return contactData.document_type;
          const jid = contactData.whatsapp_jid || '';
          const p = contactData.phone || '';
          if (jid.endsWith('@g.us') || (p.length > 12 && !p.startsWith('55'))) {
            return 'grupo';
          }
          return 'contato';
        })(),
        document_number: contactData.document_number ? formatDocumentNumber(contactData.document_number, contactData.document_type || 'cpf') : '',
        email: contactData.email || '',
        cep: initialAddresses[0]?.cep || '',
        address_neighborhood: initialAddresses[0]?.neighborhood || '',
        address_city: initialAddresses[0]?.city || '',
        address_state: initialAddresses[0]?.state || '',
        notes: contactData.notes || '',
        address_street: initialAddresses[0]?.street || '',
        address_number: initialAddresses[0]?.number || '',
        latitude: initialAddresses[0]?.latitude || '',
        longitude: initialAddresses[0]?.longitude || '',
        phone: (() => {
          let p = contactData.phone || '';
          const jid = contactData.whatsapp_jid || '';
          if (jid.endsWith('@g.us') || (p.length > 12 && !p.startsWith('55'))) {
            return p;
          }
          if (p.startsWith('55') && p.length > 10) {
            return p.substring(2);
          }
          return p;
        })(),
        bot_status: contactData.bot_status || 'active',
        company_ids: contactData.company_ids || [],
        tags: contactData.tags || [],
        addresses: initialAddresses,
        id_gastro_food: contactData.id_gastro_food || contactData.idGastroFood || '',
        customer_profile: (contactData.customer_profile && typeof contactData.customer_profile === 'object')
          ? contactData.customer_profile
          : {}
      });
      setNewPrepPreference('');
      setNewFavoriteItem('');
      setIsCompanySearchOpen(false);
      setCompanySearchQuery('');
      setIsGroupSearchOpen(false);
      setGroupSearchQuery('');
      setIsLinksSectionOpen(
        (contactData.company_ids && contactData.company_ids.length > 0) ||
        (contactData.tags && contactData.tags.length > 0)
      );
      setActiveAddressIndex(0);
      const hasAdvancedValues = Boolean(
        initialAddresses.some((addr: any) => addr.latitude || addr.longitude || addr.Distancia || addr.Tempo) ||
        contactData.id_gastro_food ||
        contactData.idGastroFood
      );
      setIsAdvancedLocationOpen(hasAdvancedValues);
    }
  }, [contactData, isOpen]);

  React.useEffect(() => {
    const fetchCompanies = async () => {
      const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      if (!tenantId) return;
      try {
        const { supabase } = await import('../services/supabase');
        // 1. Fetch explicit companies with document_type = 'cnpj'
        const { data: explicitCompanies } = await supabase
          .from('contacts')
          .select('id, name, fantasy_name')
          .eq('tenant_id', tenantId)
          .eq('document_type', 'cnpj');

        // 2. Fetch all contacts that have company_ids defined to find referenced company IDs
        const { data: contactsWithCompanies } = await supabase
          .from('contacts')
          .select('company_ids')
          .eq('tenant_id', tenantId)
          .not('company_ids', 'is', null)
          .neq('company_ids', '{}');

        const referencedIds = new Set<string>();
        if (contactsWithCompanies) {
          contactsWithCompanies.forEach(c => {
            if (Array.isArray(c.company_ids)) {
              c.company_ids.forEach((id: string) => {
                if (id) referencedIds.add(id);
              });
            }
          });
        }

        let allMergedCompanies = explicitCompanies || [];
        if (referencedIds.size > 0) {
          const explicitIds = new Set(allMergedCompanies.map(c => c.id));
          const idsToFetch = Array.from(referencedIds).filter(id => !explicitIds.has(id));
          
          if (idsToFetch.length > 0) {
            const { data: linkedCompanies } = await supabase
              .from('contacts')
              .select('id, name, fantasy_name')
              .eq('tenant_id', tenantId)
              .in('id', idsToFetch);
              
            if (linkedCompanies) {
              allMergedCompanies = [...allMergedCompanies, ...linkedCompanies];
            }
          }
        }

        setCompanies(allMergedCompanies);
      } catch (e) {}
    };
    if (isOpen) fetchCompanies();
  }, [isOpen]);

  const handleSyncCustomerProfile = async (silent = false) => {
    const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id') || contactData?.tenant_id;
    if (!tenantId || !contactData?.id) return;
    setIsSyncingProfile(true);
    try {
      const syncedContact = await syncContactProfile360(contactData.id, tenantId);
      if (syncedContact) {
        const syncedAddresses = Array.isArray(syncedContact.addresses) && syncedContact.addresses.length > 0
          ? syncedContact.addresses.map((addr: any, idx: number) => ({
              label: addr.label || (idx === 0 ? 'Principal' : `Endereço ${idx + 1}`),
              id_endereco: addr.id_endereco || addr.IdEndereco || '',
              cep: addr.cep || '',
              street: addr.street || addr.address_street || '',
              number: addr.number || addr.address_number || '',
              neighborhood: addr.neighborhood || addr.address_neighborhood || '',
              city: addr.city || addr.address_city || '',
              state: addr.state || addr.address_state || '',
              latitude: addr.latitude || '',
              longitude: addr.longitude || '',
              apartment: addr.apartment || addr.ap || '',
              block: addr.block || '',
              reference: addr.reference || '',
              Distancia: addr.Distancia || addr.distancia || '',
              Tempo: addr.Tempo || addr.tempo || ''
            }))
          : null;

        setFormData((prev) => ({
          ...prev,
          customer_profile: syncedContact.customer_profile || prev.customer_profile,
          id_gastro_food: syncedContact.id_gastro_food || prev.id_gastro_food,
          ...(syncedAddresses ? {
            addresses: syncedAddresses,
            cep: syncedAddresses[0]?.cep || prev.cep,
            address_street: syncedAddresses[0]?.street || prev.address_street,
            address_number: syncedAddresses[0]?.number || prev.address_number,
            address_neighborhood: syncedAddresses[0]?.neighborhood || prev.address_neighborhood,
            address_city: syncedAddresses[0]?.city || prev.address_city,
            address_state: syncedAddresses[0]?.state || prev.address_state
          } : {})
        }));

        useChatStore.setState((state) => ({
          contacts: state.contacts.map((c) =>
            c.id === contactData.id || c.id.startsWith(`${contactData.id}_`)
              ? {
                  ...c,
                  customer_profile: syncedContact.customer_profile || c.customer_profile,
                  addresses: syncedContact.addresses || c.addresses,
                  id_gastro_food: syncedContact.id_gastro_food || c.id_gastro_food,
                  ap: syncedContact.ap || c.ap
                }
              : c
          )
        }));
      }
    } catch (err) {
      if (!silent) console.warn('Erro ao sincronizar perfil 360:', err);
    } finally {
      setIsSyncingProfile(false);
    }
  };

  React.useEffect(() => {
    if (!isOpen || !contactData?.id) return;
    const isGrp = contactData.document_type === 'grupo' || String(contactData.whatsapp_jid || '').endsWith('@g.us');
    if (isGrp) return;
    if (!contactData.customer_profile?.version) {
      handleSyncCustomerProfile(true);
    }
  }, [isOpen, contactData?.id]);

  if (!isOpen) return null;

  const handleCnpjSearch = async () => {
    const cleanDoc = formData.document_number.replace(/\D/g, '');
    if (cleanDoc.length !== 14) {
      alert("Para buscar, digite um CNPJ válido com 14 números.");
      return;
    }
    
    setIsSearchingDoc(true);
    try {
      const res = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cleanDoc}`);
      if (!res.ok) throw new Error("CNPJ não encontrado");
      const data = await res.json();
      
      setFormData(prev => ({
        ...prev,
        name: data.razao_social || data.nome_fantasia || prev.name,
        cep: data.cep ? data.cep.replace(/\D/g, '') : prev.cep,
        address_street: data.logradouro || prev.address_street,
        address_neighborhood: data.bairro || prev.address_neighborhood,
        address_city: data.municipio || prev.address_city,
        address_state: data.uf || prev.address_state,
      }));
    } catch (e) {
      alert("Falha ao buscar CNPJ na base.");
    } finally {
      setIsSearchingDoc(false);
    }
  };

  const handleCepSearch = async () => {
    const activeAddr = formData.addresses[activeAddressIndex];
    const cleanCep = activeAddr?.cep?.replace(/\D/g, '') || '';
    if (cleanCep.length !== 8) return;
    
    setIsSearchingCep(true);
    try {
      let street = '';
      let neighborhood = '';
      let city = '';
      let state = '';
      let latitude = '';
      let longitude = '';

      // 1. Tentar AwesomeAPI (que retorna lat/lng direto)
      try {
        const awesomeRes = await fetch(`https://cep.awesomeapi.com.br/json/${cleanCep}`);
        if (awesomeRes.ok) {
          const awesomeData = await awesomeRes.json();
          if (awesomeData && !awesomeData.erro) {
            street = awesomeData.address || '';
            neighborhood = awesomeData.district || '';
            city = awesomeData.city || '';
            state = awesomeData.state || '';
            latitude = awesomeData.lat || '';
            longitude = awesomeData.lng || '';
          }
        }
      } catch (err) {
        console.warn('Erro ao buscar na AwesomeAPI, tentando ViaCEP como fallback...', err);
      }

      // 2. Se AwesomeAPI não obteve a rua ou falhou, tenta ViaCEP + Nominatim
      if (!street) {
        try {
          const viacepRes = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`);
          if (viacepRes.ok) {
            const viacepData = await viacepRes.json();
            if (viacepData && !viacepData.erro) {
              street = viacepData.logradouro || '';
              neighborhood = viacepData.bairro || '';
              city = viacepData.localidade || '';
              state = viacepData.uf || '';
              
              // Tenta Nominatim do OpenStreetMap para pegar a latitude/longitude do CEP
              try {
                const nominatimRes = await fetch(`https://nominatim.openstreetmap.org/search?postalcode=${cleanCep}&country=Brazil&format=json`, {
                  headers: { 'User-Agent': 'ChatBoot/1.0' }
                });
                if (nominatimRes.ok) {
                  const nominatimData = await nominatimRes.json();
                  if (nominatimData && nominatimData.length > 0) {
                    latitude = nominatimData[0].lat || '';
                    longitude = nominatimData[0].lon || '';
                  } else {
                    // Busca fallback usando Logradouro, Cidade, Estado
                    const queryStr = `${street}, ${city}, ${state}, Brazil`;
                    const nominatimRes2 = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(queryStr)}`, {
                      headers: { 'User-Agent': 'ChatBoot/1.0' }
                    });
                    if (nominatimRes2.ok) {
                      const nominatimData2 = await nominatimRes2.json();
                      if (nominatimData2 && nominatimData2.length > 0) {
                        latitude = nominatimData2[0].lat || '';
                        longitude = nominatimData2[0].lon || '';
                      }
                    }
                  }
                }
              } catch (nomErr) {
                console.warn('Erro ao buscar coordenadas no Nominatim:', nomErr);
              }
            }
          }
        } catch (viacepErr) {
          console.warn('Erro ao buscar no ViaCEP:', viacepErr);
        }
      }

      if (street || city) {
        const updatedAddresses = [...formData.addresses];
        updatedAddresses[activeAddressIndex] = {
          ...updatedAddresses[activeAddressIndex],
          cep: cleanCep,
          street: street || updatedAddresses[activeAddressIndex].street || '',
          neighborhood: neighborhood || updatedAddresses[activeAddressIndex].neighborhood || '',
          city: city || updatedAddresses[activeAddressIndex].city || '',
          state: state || updatedAddresses[activeAddressIndex].state || '',
          latitude: latitude || updatedAddresses[activeAddressIndex].latitude || '',
          longitude: longitude || updatedAddresses[activeAddressIndex].longitude || '',
          apartment: updatedAddresses[activeAddressIndex].apartment || '',
          block: updatedAddresses[activeAddressIndex].block || '',
          reference: updatedAddresses[activeAddressIndex].reference || ''
        };

        const syncFields = activeAddressIndex === 0 ? {
          cep: cleanCep,
          address_street: street || formData.address_street,
          address_neighborhood: neighborhood || formData.address_neighborhood,
          address_city: city || formData.address_city,
          address_state: state || formData.address_state,
          latitude: latitude || formData.latitude,
          longitude: longitude || formData.longitude
        } : {};

        setFormData(prev => ({
           ...prev,
           ...syncFields,
           addresses: updatedAddresses
        }));

        // Posiciona o foco no campo número após o auto-preenchimento
        setTimeout(() => {
          const numberInput = document.getElementById(`address-number-input-${activeAddressIndex}`);
          if (numberInput) {
            (numberInput as HTMLInputElement).focus();
          }
        }, 100);
      }
    } catch (e) {
      console.error('Erro na busca de CEP:', e);
    } finally {
      setIsSearchingCep(false);
    }
  };

  const handleFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Enter') {
      if (document.activeElement?.tagName === 'TEXTAREA') {
        return;
      }
      if (document.activeElement?.tagName === 'BUTTON' || (document.activeElement as HTMLElement)?.getAttribute('role') === 'button') {
        return;
      }
      
      e.preventDefault();
      const form = e.currentTarget;
      const focusableElements = Array.from(
        form.querySelectorAll('input:not([disabled]), select:not([disabled]), textarea:not([disabled])')
      ) as HTMLElement[];
      
      const index = focusableElements.indexOf(document.activeElement as HTMLElement);
      if (index > -1 && index < focusableElements.length - 1) {
        focusableElements[index + 1].focus();
      }
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setDocFeedback(null);
    if (!formData.name.trim()) return;

    if (formData.document_type === 'cpf' || formData.document_type === 'cnpj') {
       const cleanDoc = formData.document_number.replace(/\D/g, '');
       if (cleanDoc) {
          setIsSaving(true);
          const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
          const { supabase } = await import('../services/supabase');
          let query = supabase
            .from('contacts')
            .select('id, name, document_number, phone')
            .eq('tenant_id', tenantId)
            .or(`document_number.eq.${cleanDoc},document_number.eq."${formData.document_number}"`)
            .not('phone', 'like', 'NO_PHONE_%')
            .not('phone', 'like', 'CNPJ_%');
          
          if (contactData && contactData.id) {
             query = query.neq('id', contactData.id);
          }
          
          const { data, error } = await query.limit(1);
          
          if (!error && data && data.length > 0) {
             const dupeName = data[0].name || 'Empresa existente';
             setDocFeedback(`CNPJ já cadastrado no contato/empresa "${dupeName}". Por favor, verifique o contato existente ou utilize um CNPJ diferente.`);
             setIsSaving(false);
             return;
          }
       }
    }

    setIsSaving(true);
    try {
      const principalAddress = formData.addresses[0] || {};
      let finalPhone = formData.phone?.replace(/\D/g, '') || '';
      
      const isGroup = formData.document_type === 'grupo' || 
                      contactData?.whatsapp_jid?.endsWith('@g.us') || 
                      finalPhone.length > 12;

      if (!isGroup && finalPhone) {
        if (finalPhone.length <= 11) {
          finalPhone = '55' + finalPhone;
        } else if (finalPhone.length > 11 && !finalPhone.startsWith('55')) {
          finalPhone = '55' + finalPhone;
        }
      }

      const finalPayload = {
        ...formData,
        phone: finalPhone,
        cep: principalAddress.cep || '',
        address_street: principalAddress.street || '',
        address_number: principalAddress.number || '',
        address_neighborhood: principalAddress.neighborhood || '',
        address_city: principalAddress.city || '',
        address_state: principalAddress.state || '',
        latitude: principalAddress.latitude || '',
        longitude: principalAddress.longitude || '',
        ap: principalAddress.apartment || '',
        block: principalAddress.block || '',
        reference: principalAddress.reference || ''
      };
      await onSave(finalPayload);
      onClose();
    } catch (err: any) {
      if (err?.code === 'CNPJ_DUPLICATE' || err?.message?.includes('CNPJ já cadastrado')) {
        setDocFeedback(err.message);
      } else {
        setDocFeedback(err?.message || 'Erro ao salvar alterações do contato.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const loyaltySummary = computeClientLoyaltySummary(formData.customer_profile);
  const isGroupContact =
    formData.document_type === 'grupo' ||
    String(contactData?.whatsapp_jid || '').endsWith('@g.us');

  const updateProfileField = (patch: Partial<CustomerProfile360>) => {
    setFormData((prev) => {
      const nextRaw = { ...(prev.customer_profile || {}), ...patch, version: 1 };
      const summary = computeClientLoyaltySummary(nextRaw);
      return {
        ...prev,
        customer_profile: {
          ...nextRaw,
          customer_tier: summary.tier,
          customer_tier_label: summary.label,
          trusted_pix_receipt: summary.trustedPix
        }
      };
    });
  };

  return (
    <div className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-xl animate-in fade-in duration-200 overflow-x-hidden">
      <div 
        className="bg-[#f0f2f5] dark:bg-[#111b21] border border-white/20 dark:border-white/10 rounded-t-[32px] sm:rounded-3xl w-full sm:w-[95%] max-w-3xl shadow-[0_12px_40px_rgba(0,0,0,0.35)] flex flex-col max-h-[92vh] animate-in slide-in-from-bottom sm:zoom-in-95 duration-200 overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-6 sm:py-5 bg-white/95 dark:bg-[#202c33]/95 backdrop-blur-md border-b border-gray-200 dark:border-white/10 shrink-0">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className={cn(
              "w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 shadow-sm border",
              !isGroupContact && loyaltySummary.tier === 'super_cliente'
                ? "bg-gradient-to-br from-amber-500/20 to-yellow-500/10 border-amber-500/30 text-amber-500"
                : "bg-[#00a884]/10 border-[#00a884]/20 text-[#00a884]"
            )}>
               {isGroupContact ? <Users size={24} /> : loyaltySummary.tier === 'super_cliente' ? <Award size={24} /> : <User size={24} />}
            </div>
            <div className="min-w-0">
               <div className="flex flex-wrap items-center gap-2">
                 <h2 className="text-lg sm:text-xl font-extrabold tracking-tight text-[#111b21] dark:text-[#e9edef]">Ficha do Contato</h2>
                 {!isGroupContact && (
                   <span className={cn(
                     "inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold uppercase tracking-wider border",
                     loyaltySummary.tier === 'super_cliente'
                       ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30"
                       : loyaltySummary.tier === 'conhecido'
                       ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30"
                       : "bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30"
                   )}>
                     {loyaltySummary.tier === 'super_cliente' && <Star size={11} className="fill-current" />}
                     {loyaltySummary.label} • {loyaltySummary.count} {loyaltySummary.count === 1 ? 'pedido' : 'pedidos'}
                   </span>
                 )}
                 {!isGroupContact && loyaltySummary.trustedPix && (
                   <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25">
                     <ShieldCheck size={11} /> PIX Confiável
                   </span>
                 )}
               </div>
               <p className="text-xs sm:text-sm text-gray-500 dark:text-[#8696a0] truncate">
                 Prontuário 360º, múltiplos endereços, memória da IA e histórico de compras
               </p>
            </div>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            {!isGroupContact && contactData?.id && (
              <button
                type="button"
                onClick={() => handleSyncCustomerProfile(false)}
                disabled={isSyncingProfile}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-xl text-xs font-bold bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25 transition-all active:scale-95 disabled:opacity-50"
                title="Sincronizar histórico de pedidos, endereços e preferências do GastroFood e WhatsApp"
              >
                <RefreshCw size={14} className={cn(isSyncingProfile && "animate-spin")} />
                <span className="hidden sm:inline">{isSyncingProfile ? 'Sincronizando...' : 'Sincronizar Histórico'}</span>
              </button>
            )}
            <button onClick={onClose} className="p-2.5 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-gray-100 dark:hover:bg-white/5 transition-colors active:scale-95">
              <X size={22} className="text-gray-500" />
            </button>
          </div>
        </div>
        
        <div className="flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar p-4 sm:p-6">
          <form id="crm-contact-form" onSubmit={handleSubmit} onKeyDown={handleFormKeyDown} className="flex flex-col gap-5">

            {/* Faixa Executiva 360º de Inteligência do Cliente */}
            {!isGroupContact && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-white/90 dark:bg-[#202c33]/90 p-3.5 rounded-2xl border border-black/5 dark:border-white/10 shadow-sm">
                  <span className="uppercase text-[10px] font-black tracking-wider text-slate-400 dark:text-[#8696a0] block">Pedidos na Casa</span>
                  <div className="mt-1 flex items-baseline gap-1.5">
                    <span className="text-xl font-black text-slate-900 dark:text-white">{loyaltySummary.count}</span>
                    <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">{loyaltySummary.label}</span>
                  </div>
                </div>

                <div className="bg-white/90 dark:bg-[#202c33]/90 p-3.5 rounded-2xl border border-black/5 dark:border-white/10 shadow-sm">
                  <span className="uppercase text-[10px] font-black tracking-wider text-slate-400 dark:text-[#8696a0] block">Ticket Médio</span>
                  <div className="mt-1 flex items-baseline gap-1.5">
                    <span className="text-lg font-black text-slate-900 dark:text-white">
                      R$ {Number(formData.customer_profile?.average_ticket || 0).toFixed(2).replace('.', ',')}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-500 dark:text-[#8696a0]">
                    Total: R$ {Number(formData.customer_profile?.total_spent || 0).toFixed(2).replace('.', ',')}
                  </span>
                </div>

                <div className="bg-white/90 dark:bg-[#202c33]/90 p-3.5 rounded-2xl border border-black/5 dark:border-white/10 shadow-sm">
                  <span className="uppercase text-[10px] font-black tracking-wider text-slate-400 dark:text-[#8696a0] block">Hábito Principal</span>
                  <div className="mt-1 text-xs font-extrabold text-slate-800 dark:text-slate-100 truncate">
                    {formData.customer_profile?.preferred_fulfillment === 'delivery'
                      ? '🛵 Sempre Entrega'
                      : formData.customer_profile?.preferred_fulfillment === 'pickup'
                      ? '🏪 Sempre Retirada'
                      : '🔄 Perguntar Entrega/Retirada'}
                  </div>
                  <span className="text-[10px] text-slate-500 dark:text-[#8696a0] block truncate">
                    {formData.customer_profile?.cutlery_preference === 'no_cutlery'
                      ? 'Sem talheres descartáveis'
                      : formData.customer_profile?.cutlery_preference === 'wants_cutlery'
                      ? 'Com talheres descartáveis'
                      : 'Talheres: padrão'}
                  </span>
                </div>

                <div className="bg-white/90 dark:bg-[#202c33]/90 p-3.5 rounded-2xl border border-black/5 dark:border-white/10 shadow-sm">
                  <span className="uppercase text-[10px] font-black tracking-wider text-slate-400 dark:text-[#8696a0] block">Comprovante PIX</span>
                  <div className={cn(
                    "mt-1 text-xs font-extrabold truncate",
                    loyaltySummary.trustedPix
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-amber-600 dark:text-amber-400"
                  )}>
                    {loyaltySummary.trustedPix ? '✅ Libera + Aviso Caixa' : '🔒 Aguarda Operador'}
                  </div>
                  <span className="text-[10px] text-slate-500 dark:text-[#8696a0] block truncate">
                    {loyaltySummary.trustedPix ? 'Cliente > 2 pedidos' : 'Regra até 2 pedidos'}
                  </span>
                </div>
              </div>
            )}
            
            {/* Seção Principal */}
            <div className="bg-white dark:bg-[#202c33] p-5 rounded-2xl border border-gray-100 dark:border-white/5 shadow-sm space-y-4">
               <h3 className="text-sm font-semibold text-[#00a884] uppercase tracking-wider mb-2">Dados Principais</h3>
                      <div className="flex flex-col sm:flex-row gap-4">
                    <div className="w-full sm:w-1/3">
                      <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Tipo de Documento</label>
                      <select 
                        value={formData.document_type}
                        onChange={e => {
                          setFormData({...formData, document_type: e.target.value});
                          setDocFeedback(null);
                        }}
                        className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                      >
                         <option value="contato">Contato</option>
                         <option value="cpf">CPF</option>
                         <option value="cnpj">CNPJ</option>
                         <option value="grupo">Grupo</option>
                      </select>
                    </div>
                    
                    {formData.document_type !== 'contato' && formData.document_type !== 'grupo' && (
                      <div className="w-full sm:w-2/3 flex flex-col relative">
                        <label className="flex justify-between text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">
                           <span>Número do Documento</span>
                           {formData.document_type === 'cnpj' && (
                             <span className="text-[#00a884] cursor-pointer hover:underline flex items-center gap-1" onClick={handleCnpjSearch}>
                               {isSearchingDoc ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />} Autocompletar
                             </span>
                           )}
                        </label>
                        <div className="relative">
                           <FileText size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                           <input 
                             type="text" 
                             value={formData.document_number}
                             onChange={e => {
                               setFormData({...formData, document_number: formatDocumentNumber(e.target.value, formData.document_type)});
                               setDocFeedback(null);
                             }}
                             placeholder={formData.document_type === 'cpf' ? '000.000.000-00' : '00.000.000/0000-00'}
                             className="w-full pl-10 pr-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                           />
                        </div>
                        {docFeedback && (
                          <div className="text-red-500 text-xs mt-1.5 flex items-center gap-1.5 animate-in fade-in duration-200">
                            <AlertCircle size={14} className="shrink-0" />
                            <span>{docFeedback}</span>
                          </div>
                        )}
                      </div>
                    )}
               </div>

               <div className="flex flex-col sm:flex-row gap-4">
                  <div className="w-full sm:w-1/2">
                     <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Celular (ID)</label>
                     <div className="relative">
                        <Phone size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                        {formData.document_type !== 'grupo' && (
                          <span className="absolute left-9 top-1/2 -translate-y-1/2 text-gray-400 dark:text-[#8696a0] font-mono text-sm border-r border-gray-200 dark:border-white/10 pr-2">
                            +55
                          </span>
                        )}
                        <input 
                          type="text" 
                          value={formData.phone}
                          onChange={e => {
                            let val = e.target.value.replace(/\D/g, '');
                            if (formData.document_type !== 'grupo' && val.startsWith('55') && val.length > 10) {
                              val = val.substring(2);
                            }
                            setFormData({...formData, phone: val});
                          }}
                          className={cn(
                            "w-full pr-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all font-mono",
                            formData.document_type === 'grupo' ? "pl-10" : "pl-20"
                          )}
                          placeholder={formData.document_type === 'grupo' ? 'ID do grupo' : '11999999999'}
                        />
                     </div>
                  </div>
                  <div className="w-full sm:w-1/2">
                     <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Status do Robô</label>
                     <select 
                       value={formData.bot_status}
                       onChange={e => setFormData({...formData, bot_status: e.target.value})}
                       className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                     >
                        <option value="active">🟢 Ativo</option>
                        <option value="paused">🔴 Pausado</option>
                     </select>
                  </div>
               </div>

               <div>
                 <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Nome Completo <span className="text-red-500">*</span></label>
                 <div className="relative">
                   <User size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                   <input 
                     type="text" 
                     value={formData.name}
                     onChange={e => setFormData({...formData, name: e.target.value})}
                     className="w-full pl-10 pr-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                     autoFocus
                   />
                 </div>
               </div>

                {formData.document_type === 'cnpj' && (
                  <div>
                    <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Nome Fantasia</label>
                    <div className="relative">
                      <User size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                      <input 
                        type="text" 
                        value={formData.fantasy_name}
                        onChange={e => setFormData({...formData, fantasy_name: e.target.value})}
                        className="w-full pl-10 pr-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                      />
                    </div>
                  </div>
                )}

               <div>
                  <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">E-mail</label>
                  <div className="relative">
                    <Mail size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                    <input 
                      type="email" 
                      value={formData.email}
                      onChange={e => setFormData({...formData, email: e.target.value})}
                      className="w-full pl-10 pr-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                      placeholder="email@empresa.com.br"
                    />
                  </div>
                </div>

                {/* Seção Empresas & Redes / Grupos Empresariais */}
                <div className="border-t border-gray-100 dark:border-white/5 pt-4 mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsLinksSectionOpen(!isLinksSectionOpen);
                      setIsCompanySearchOpen(false);
                      setIsGroupSearchOpen(false);
                    }}
                    className="flex items-center justify-between w-full text-xs font-bold text-[#00a884] uppercase tracking-wider hover:text-[#008f6f] transition-colors focus:outline-none"
                  >
                    <div className="flex items-center gap-2">
                      <ChevronDown size={16} className={cn("transition-transform duration-200", isLinksSectionOpen && "rotate-180")} />
                      <span>Empresas & Redes / Grupos Empresariais</span>
                    </div>
                    {((formData.company_ids?.length || 0) + (formData.tags?.length || 0)) > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-[#00a884]/15 text-[#00a884] text-[10px] font-bold">
                        {(formData.company_ids?.length || 0) + (formData.tags?.length || 0)} vinculado(s)
                      </span>
                    )}
                  </button>
                  
                  {isLinksSectionOpen && (
                      <div className="flex flex-col sm:flex-row gap-4 mt-4 animate-in fade-in slide-in-from-top-2 duration-200">
                        {/* Empresas Vinculadas */}
                        <div className="w-full sm:w-1/2 flex flex-col relative">
                          <label className="flex items-center justify-between text-xs font-semibold text-gray-500 dark:text-[#8696a0] mb-1">
                            <span className="flex items-center gap-1.5">
                              <Building2 size={14} className="text-[#00a884]" />
                              Empresas
                              {formData.company_ids && formData.company_ids.length > 0 && (
                                <span className="px-1.5 py-0.5 rounded-full bg-[#00a884]/10 text-[#00a884] text-[10px] font-bold">
                                  {formData.company_ids.length}
                                </span>
                              )}
                            </span>
                            <button 
                              type="button"
                              onClick={() => {
                                setIsCompanySearchOpen(!isCompanySearchOpen);
                                setIsGroupSearchOpen(false);
                              }}
                              className={cn(
                                "px-2 py-0.5 rounded-md border text-[10px] font-bold flex items-center gap-1 transition-all active:scale-95",
                                isCompanySearchOpen 
                                  ? "bg-[#00a884]/10 border-[#00a884]/20 text-[#00a884] shadow-sm"
                                  : "bg-[#f0f2f5] dark:bg-[#111b21] border-transparent text-gray-500 hover:text-[#00a884]"
                              )}
                              title="Buscar e vincular empresas"
                            >
                              <Search size={10} />
                              {isCompanySearchOpen ? 'Fechar' : 'Buscar'}
                            </button>
                          </label>

                          {/* Badges de empresas ativas resumidas quando fechado */}
                          {!isCompanySearchOpen && formData.company_ids && formData.company_ids.length > 0 && (
                            <div className="flex flex-wrap gap-1 p-1.5 bg-[#f0f2f5] dark:bg-[#111b21] rounded-xl border border-transparent min-h-[38px] items-center">
                              {formData.company_ids.map(cId => {
                                const comp = companies.find(c => c.id === cId);
                                if (!comp) return null;
                                return (
                                  <span 
                                    key={`badge-${cId}`} 
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-[#202c33] border border-gray-200 dark:border-white/5 text-[10px] font-bold text-[#111b21] dark:text-[#e9edef] uppercase tracking-wider shadow-sm"
                                  >
                                    {comp.name?.toUpperCase() || comp.fantasy_name?.toUpperCase()}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                          {!isCompanySearchOpen && (!formData.company_ids || formData.company_ids.length === 0) && (
                            <div className="flex items-center px-3 py-2 bg-[#f0f2f5] dark:bg-[#111b21] rounded-xl border border-transparent min-h-[38px] text-[11px] text-gray-400">
                              Nenhuma vinculada
                            </div>
                          )}

                          {/* Lista colapsável de busca de empresas */}
                          {isCompanySearchOpen && (
                            <div className="w-full bg-white dark:bg-[#202c33] border border-gray-200 dark:border-white/5 rounded-2xl p-2.5 flex flex-col gap-2.5 shadow-lg absolute top-[44px] left-0 right-0 z-30 animate-in fade-in slide-in-from-top-2 duration-200">
                              <div className="relative">
                                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                                <input 
                                  type="text"
                                  value={companySearchQuery}
                                  onChange={e => setCompanySearchQuery(e.target.value)}
                                  placeholder="Filtrar empresas..."
                                  className="w-full pl-9 pr-8 py-2 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-xs text-[#111b21] dark:text-[#e9edef] transition-all"
                                  autoFocus
                                />
                                {companySearchQuery && (
                                  <button 
                                    type="button" 
                                    onClick={() => setCompanySearchQuery('')}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-red-500 p-0.5 rounded"
                                  >
                                    <X size={12} />
                                  </button>
                                )}
                              </div>

                              <div className="w-full max-h-[140px] overflow-y-auto bg-[#f0f2f5] dark:bg-[#111b21] rounded-xl p-1.5 styled-scrollbar flex flex-col gap-0.5">
                                {(() => {
                                  const sortedCompanies = [...companies].sort((a, b) => {
                                    const nameA = (a.fantasy_name || a.name || '').toUpperCase();
                                    const nameB = (b.fantasy_name || b.name || '').toUpperCase();
                                    return nameA.localeCompare(nameB);
                                  });

                                  const filteredCompanies = sortedCompanies.filter(c => {
                                    const term = companySearchQuery.toLowerCase();
                                    const fantasy = (c.fantasy_name || '').toLowerCase();
                                    const name = (c.name || '').toLowerCase();
                                    return fantasy.includes(term) || name.includes(term);
                                  });

                                  if (filteredCompanies.length === 0) {
                                    return <div className="text-xs text-gray-500 text-center py-4">Nenhuma empresa encontrada</div>;
                                  }

                                  return filteredCompanies.map(c => {
                                    const name = (c.name || '').toUpperCase();
                                    const fantasy = c.fantasy_name && c.fantasy_name.toLowerCase() !== c.name?.toLowerCase() 
                                      ? c.fantasy_name.toUpperCase() 
                                      : '';
                                    const isChecked = formData.company_ids?.includes(c.id) || false;
                                    
                                    return (
                                      <label key={c.id} className="flex items-center gap-2.5 p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded-lg cursor-pointer transition-colors group">
                                        <div className="relative flex items-center justify-center">
                                          <input
                                            type="checkbox"
                                            checked={isChecked}
                                            onChange={(e) => {
                                              const currentIds = formData.company_ids || [];
                                              if (e.target.checked) {
                                                setFormData({...formData, company_ids: [...currentIds, c.id]});
                                              } else {
                                                setFormData({...formData, company_ids: currentIds.filter(id => id !== c.id)});
                                              }
                                            }}
                                            className="peer w-4 h-4 cursor-pointer appearance-none border border-gray-400 dark:border-gray-600 rounded bg-transparent checked:bg-[#00a884] checked:border-[#00a884] transition-all"
                                          />
                                          <svg className="absolute w-3 h-3 text-white pointer-events-none opacity-0 peer-checked:opacity-100 scale-50 peer-checked:scale-100 transition-all" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                                        </div>
                                        <span className="text-xs text-[#111b21] dark:text-[#e9edef] truncate group-hover:text-[#00a884] transition-colors font-bold tracking-wide flex items-center gap-2">
                                          <span>{name}</span>
                                          {fantasy && (
                                            <span className="text-[10px] text-gray-500 dark:text-[#8696a0] font-normal normal-case px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5">
                                              {fantasy}
                                            </span>
                                          )}
                                        </span>
                                      </label>
                                    );
                                  });
                                })()}
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Grupo de Empresas */}
                        <div className="w-full sm:w-1/2 flex flex-col relative">
                          <label className="flex items-center justify-between text-xs font-semibold text-gray-500 dark:text-[#8696a0] mb-1">
                            <span className="flex items-center gap-1.5">
                              <Building size={14} className="text-[#00a884]" />
                              Rede / Grupo Empresarial
                              {formData.tags && formData.tags.length > 0 && (
                                <span className="px-1.5 py-0.5 rounded-full bg-[#00a884]/10 text-[#00a884] text-[10px] font-bold">
                                  {formData.tags.length}
                                </span>
                              )}
                            </span>
                            <button 
                              type="button"
                              onClick={() => {
                                setIsGroupSearchOpen(!isGroupSearchOpen);
                                setIsCompanySearchOpen(false);
                              }}
                              className={cn(
                                "px-2 py-0.5 rounded-md border text-[10px] font-bold flex items-center gap-1 transition-all active:scale-95",
                                isGroupSearchOpen 
                                  ? "bg-[#00a884]/10 border-[#00a884]/20 text-[#00a884] shadow-sm"
                                  : "bg-[#f0f2f5] dark:bg-[#111b21] border-transparent text-gray-500 hover:text-[#00a884]"
                              )}
                              title="Selecionar grupos empresariais"
                            >
                              <Search size={10} />
                              {isGroupSearchOpen ? 'Fechar' : 'Buscar'}
                            </button>
                          </label>

                          {/* Badges de grupos ativos resumidos quando fechado */}
                          {!isGroupSearchOpen && formData.tags && formData.tags.length > 0 && (
                            <div className="flex flex-wrap gap-1 p-1 bg-[#f0f2f5] dark:bg-[#111b21] rounded-xl border border-transparent min-h-[38px] items-center">
                              {formData.tags.map(tagId => {
                                const grp = contactGroups.find(g => g.id === tagId);
                                if (!grp) return null;
                                return (
                                  <span 
                                    key={`badge-group-${tagId}`} 
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold border bg-opacity-10 dark:bg-opacity-10 backdrop-blur-sm shadow-sm"
                                    style={{ 
                                       backgroundColor: `${grp.color}15`, 
                                       borderColor: `${grp.color}30`,
                                       color: grp.color 
                                    }}
                                  >
                                    <span 
                                      className="w-1.5 h-1.5 rounded-full shrink-0" 
                                      style={{ backgroundColor: grp.color || '#00a884' }}
                                    />
                                    {grp.name}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                          {!isGroupSearchOpen && (!formData.tags || formData.tags.length === 0) && (
                            <div className="flex items-center px-3 py-2 bg-[#f0f2f5] dark:bg-[#111b21] rounded-xl border border-transparent min-h-[38px] text-[11px] text-gray-400">
                              Nenhum grupo
                            </div>
                          )}

                          {/* Lista colapsável de busca do grupo */}
                          {isGroupSearchOpen && (
                            <div className="w-full bg-white dark:bg-[#202c33] border border-gray-200 dark:border-white/5 rounded-2xl p-2.5 flex flex-col gap-2.5 shadow-lg absolute top-[44px] left-0 right-0 z-30 animate-in fade-in slide-in-from-top-2 duration-200">
                              <div className="relative">
                                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                                <input 
                                  type="text"
                                  value={groupSearchQuery}
                                  onChange={e => setGroupSearchQuery(e.target.value)}
                                  placeholder="Filtrar grupos..."
                                  className="w-full pl-9 pr-8 py-2 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-xs text-[#111b21] dark:text-[#e9edef] transition-all"
                                  autoFocus
                                />
                                {groupSearchQuery && (
                                  <button 
                                    type="button" 
                                    onClick={() => setGroupSearchQuery('')}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-red-500 p-0.5 rounded"
                                  >
                                    <X size={12} />
                                  </button>
                                )}
                              </div>

                              <div className="w-full max-h-[140px] overflow-y-auto bg-[#f0f2f5] dark:bg-[#111b21] rounded-xl p-1.5 styled-scrollbar flex flex-col gap-0.5">
                                {(() => {
                                  const filteredGroups = contactGroups.filter(g => 
                                    g.name.toLowerCase().includes(groupSearchQuery.toLowerCase())
                                  );

                                  if (filteredGroups.length === 0) {
                                    return <div className="text-xs text-gray-500 text-center py-4">Nenhum grupo encontrado</div>;
                                  }

                                  return filteredGroups.map(g => {
                                    const isChecked = formData.tags?.includes(g.id) || false;
                                    
                                    return (
                                      <label key={g.id} className="flex items-center gap-2.5 p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded-lg cursor-pointer transition-colors group">
                                        <div className="relative flex items-center justify-center">
                                          <input
                                            type="checkbox"
                                            checked={isChecked}
                                            onChange={(e) => {
                                              const currentTags = formData.tags || [];
                                              if (e.target.checked) {
                                                setFormData({...formData, tags: [...currentTags, g.id]});
                                              } else {
                                                setFormData({...formData, tags: currentTags.filter(id => id !== g.id)});
                                              }
                                            }}
                                            className="peer w-4 h-4 cursor-pointer appearance-none border border-gray-400 dark:border-gray-600 rounded bg-transparent checked:bg-[#00a884] checked:border-[#00a884] transition-all"
                                          />
                                          <svg className="absolute w-3 h-3 text-white pointer-events-none opacity-0 peer-checked:opacity-100 scale-50 peer-checked:scale-100 transition-all" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                                        </div>
                                        <span className="text-xs text-[#111b21] dark:text-[#e9edef] truncate group-hover:text-[#00a884] transition-colors font-bold tracking-wide flex items-center gap-2">
                                          <span 
                                            className="w-2.5 h-2.5 rounded-full shrink-0" 
                                            style={{ backgroundColor: g.color || '#00a884' }}
                                          />
                                          <span>{g.name}</span>
                                        </span>
                                      </label>
                                    );
                                  });
                                })()}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

            {/* Seção Endereço */}
             <div className="bg-white dark:bg-[#202c33] p-5 rounded-2xl border border-gray-100 dark:border-white/5 shadow-sm space-y-4">
                <div className="flex items-center justify-between border-b border-gray-100 dark:border-white/5 pb-2">
                   <h3 className="text-sm font-semibold text-[#00a884] uppercase tracking-wider flex items-center gap-1.5">
                     <MapPin size={16} /> Endereço
                   </h3>
                   <span className="text-xs text-gray-400 font-normal normal-case flex items-center gap-1 cursor-pointer hover:text-[#00a884]" onClick={handleCepSearch}>
                      {isSearchingCep && <Loader2 size={12} className="animate-spin" />} Buscar CEP
                   </span>
                </div>

                {/* Tabs de Múltiplos Endereços com Apelidos */}
                <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 dark:border-white/5 pb-3">
                  {formData.addresses.map((addr, idx) => {
                    const tabLabel = addr.label || (idx === 0 ? 'Principal' : `Endereço ${idx + 1}`);
                    const shortMeta = addr.number ? `• Nº ${addr.number}${addr.apartment ? ` (${addr.apartment})` : ''}` : '';
                    return (
                    <div
                      key={`addr-tab-${idx}`}
                      className={cn(
                        "flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-xl text-xs font-bold cursor-pointer transition-all border active:scale-95",
                        activeAddressIndex === idx
                          ? "bg-[#00a884]/15 border-[#00a884]/35 text-[#00a884] shadow-sm"
                          : "bg-[#f0f2f5] dark:bg-[#111b21] border-transparent text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                      )}
                      onClick={() => setActiveAddressIndex(idx)}
                    >
                      <MapPin size={13} className="shrink-0" />
                      <span>{tabLabel}</span>
                      {shortMeta && <span className="text-[10px] opacity-75 font-medium">{shortMeta}</span>}
                      {idx > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const updated = formData.addresses.filter((_, i) => i !== idx);
                            setFormData({ ...formData, addresses: updated });
                            if (activeAddressIndex >= updated.length) {
                              setActiveAddressIndex(updated.length - 1);
                            }
                          }}
                          className="hover:text-red-500 p-0.5 rounded transition-colors ml-0.5"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  );
                  })}
                  
                  {formData.addresses.length < 5 && (
                    <button
                      type="button"
                      onClick={() => {
                        const nextIdx = formData.addresses.length;
                        const newAddress = {
                          label: nextIdx === 1 ? 'Trabalho' : `Endereço ${nextIdx + 1}`,
                          id_endereco: '',
                          cep: '',
                          street: '',
                          number: '',
                          neighborhood: '',
                          city: '',
                          state: '',
                          latitude: '',
                          longitude: '',
                          apartment: '',
                          block: '',
                          reference: '',
                          Distancia: '',
                          Tempo: ''
                        };
                        setFormData({
                          ...formData,
                          addresses: [...formData.addresses, newAddress]
                        });
                        setActiveAddressIndex(formData.addresses.length);
                      }}
                      className="flex items-center gap-1 px-3.5 py-2 min-h-[40px] rounded-xl text-xs font-bold border border-dashed border-gray-300 dark:border-gray-700 text-gray-500 hover:border-[#00a884] hover:text-[#00a884] transition-all active:scale-95"
                    >
                      <Plus size={13} /> + Novo Endereço
                    </button>
                  )}
                </div>

                {/* Form fields for the active address tab */}
                {(() => {
                  const currentAddress = formData.addresses[activeAddressIndex] || {
                    cep: '',
                    street: '',
                    number: '',
                    neighborhood: '',
                    city: '',
                    state: '',
                    latitude: '',
                    longitude: '',
                    apartment: '',
                    block: '',
                    reference: ''
                  };

                  const updateActiveAddressField = (field: string, value: string) => {
                    const updated = [...formData.addresses];
                    updated[activeAddressIndex] = {
                      ...updated[activeAddressIndex],
                      [field]: value
                    };
                    
                    const syncFields = activeAddressIndex === 0 ? {
                      cep: field === 'cep' ? value : formData.cep,
                      address_street: field === 'street' ? value : formData.address_street,
                      address_number: field === 'number' ? value : formData.address_number,
                      address_neighborhood: field === 'neighborhood' ? value : formData.address_neighborhood,
                      address_city: field === 'city' ? value : formData.address_city,
                      address_state: field === 'state' ? value : formData.address_state,
                      latitude: field === 'latitude' ? value : formData.latitude,
                      longitude: field === 'longitude' ? value : formData.longitude,
                      ap: field === 'apartment' ? value : (formData as any).ap || '',
                      block: field === 'block' ? value : (formData as any).block || '',
                      reference: field === 'reference' ? value : (formData as any).reference || ''
                    } : {};

                    setFormData({
                      ...formData,
                      ...syncFields,
                      addresses: updated
                    });
                  };

                  return (
                    <div className="space-y-4">
                      {/* Apelido do Endereço para a IA Luna identificar Casa vs Trabalho */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#f0f2f5]/70 dark:bg-[#111b21]/70 p-3 rounded-xl border border-black/5 dark:border-white/5">
                        <div className="flex-1">
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-[#8696a0] mb-1">
                            Apelido deste Endereço (usado pela IA quando há 2+ endereços)
                          </label>
                          <input
                            type="text"
                            value={currentAddress.label ?? (activeAddressIndex === 0 ? 'Principal' : `Endereço ${activeAddressIndex + 1}`)}
                            onChange={(e) => updateActiveAddressField('label', e.target.value)}
                            placeholder="Ex: Casa, Trabalho, Portaria, Filial..."
                            className="w-full px-3 py-1.5 bg-white dark:bg-[#202c33] border border-gray-200 dark:border-white/10 focus:border-[#00a884]/50 rounded-lg outline-none text-xs font-semibold text-[#111b21] dark:text-[#e9edef]"
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 pt-1 sm:pt-4">
                          {['Casa', 'Trabalho', 'Principal', 'Comercial'].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => updateActiveAddressField('label', preset)}
                              className={cn(
                                "px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all active:scale-95 border",
                                currentAddress.label === preset
                                  ? "bg-[#00a884]/15 border-[#00a884]/40 text-[#00a884]"
                                  : "bg-white dark:bg-[#202c33] border-gray-200 dark:border-white/10 text-gray-500 dark:text-[#8696a0] hover:text-[#00a884]"
                              )}
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-4">
                        <div className="w-full sm:w-1/3">
                          <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">CEP</label>
                          <input 
                            type="text" 
                            value={currentAddress.cep || ''}
                            onBlur={handleCepSearch}
                            onChange={e => updateActiveAddressField('cep', e.target.value)}
                            className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                            placeholder="00000-000"
                          />
                        </div>
                        <div className="w-full sm:w-2/3 flex gap-4">
                          <div className="w-2/3">
                            <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Rua / Logradouro</label>
                            <input 
                              type="text" 
                              value={currentAddress.street || ''}
                              onChange={e => updateActiveAddressField('street', e.target.value)}
                              className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                            />
                          </div>
                          <div className="w-1/3">
                            <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Número</label>
                            <input 
                              type="text" 
                              id={`address-number-input-${activeAddressIndex}`}
                              value={currentAddress.number || ''}
                              onChange={e => updateActiveAddressField('number', e.target.value)}
                              placeholder="Nº"
                              className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-4">
                        <div className="w-full sm:w-1/2">
                           <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Bairro</label>
                           <input 
                             type="text" 
                             value={currentAddress.neighborhood || ''}
                             onChange={e => updateActiveAddressField('neighborhood', e.target.value)}
                             className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                           />
                        </div>
                        <div className="w-full sm:w-1/2">
                           <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Cidade / UF</label>
                           <div className="flex gap-2">
                             <input 
                               type="text" 
                               value={currentAddress.city || ''}
                               onChange={e => updateActiveAddressField('city', e.target.value)}
                               className="w-2/3 px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                             />
                             <input 
                               type="text" 
                               value={currentAddress.state || ''}
                               onChange={e => updateActiveAddressField('state', e.target.value)}
                               placeholder="UF"
                               className="w-1/3 px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all text-center uppercase"
                               maxLength={2}
                             />
                           </div>
                        </div>
                      </div>

                      {/* Novos campos: Ap, Bloco e Referência */}
                      <div className="flex flex-col sm:flex-row gap-4">
                        <div className="w-full sm:w-1/4">
                           <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Ap / Apto</label>
                           <input 
                             type="text" 
                             value={currentAddress.apartment || ''}
                             onChange={e => updateActiveAddressField('apartment', e.target.value)}
                             placeholder="Ex: Apto 12"
                             className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                           />
                        </div>
                        <div className="w-full sm:w-1/4">
                           <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Bloco</label>
                           <input 
                             type="text" 
                             value={currentAddress.block || ''}
                             onChange={e => updateActiveAddressField('block', e.target.value)}
                             placeholder="Ex: Bloco B"
                             className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                           />
                        </div>
                        <div className="w-full sm:w-2/4">
                           <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Ponto de Referência</label>
                           <input 
                             type="text" 
                             value={currentAddress.reference || ''}
                             onChange={e => updateActiveAddressField('reference', e.target.value)}
                             placeholder="Ex: Próximo ao mercado"
                             className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
                           />
                        </div>
                      </div>

                      {/* Menu Suspenso: Geolocalização & GastroFood */}
                      <div className="mt-2 border border-gray-200 dark:border-white/10 rounded-2xl overflow-hidden transition-all bg-gray-50/50 dark:bg-[#182229]/50 shadow-sm">
                        <button
                          type="button"
                          onClick={() => setIsAdvancedLocationOpen(!isAdvancedLocationOpen)}
                          className="w-full px-4 py-3 flex items-center justify-between bg-gray-100/70 dark:bg-[#1f2c34] hover:bg-gray-200/60 dark:hover:bg-[#2a3942] transition-all cursor-pointer select-none text-left"
                        >
                          <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-lg bg-[#00a884]/10 dark:bg-[#00a884]/20 flex items-center justify-center text-[#00a884]">
                              <Building2 size={18} />
                            </div>
                            <div>
                              <span className="text-xs font-bold text-gray-800 dark:text-gray-200 uppercase tracking-wider block">
                                Geolocalização & GastroFood
                              </span>
                              <span className="text-[11px] text-gray-500 dark:text-[#8696a0] font-normal">
                                Latitude, Longitude, Distância, Tempo e ID GastroFood
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            {(currentAddress.latitude || currentAddress.longitude || currentAddress.Distancia || currentAddress.Tempo || formData.id_gastro_food) && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#00a884]/15 text-[#00a884] dark:bg-[#00a884]/25">
                                Preenchido
                              </span>
                            )}
                            <div className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-transform">
                              {isAdvancedLocationOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                            </div>
                          </div>
                        </button>

                        {isAdvancedLocationOpen && (
                          <div className="p-4 space-y-4 border-t border-gray-200 dark:border-white/10 bg-white dark:bg-[#111b21]">
                            {/* Latitude & Longitude */}
                            <div className="flex flex-col sm:flex-row gap-4">
                              <div className="w-full sm:w-1/2">
                                 <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Latitude</label>
                                 <input 
                                   type="text" 
                                   value={currentAddress.latitude || ''}
                                   onChange={e => updateActiveAddressField('latitude', e.target.value)}
                                   placeholder="-23.550520"
                                   className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-gray-200 dark:border-white/10 focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all font-mono text-xs"
                                 />
                              </div>
                              <div className="w-full sm:w-1/2">
                                 <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Longitude</label>
                                 <input 
                                   type="text" 
                                   value={currentAddress.longitude || ''}
                                   onChange={e => updateActiveAddressField('longitude', e.target.value)}
                                   placeholder="-46.633308"
                                   className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-gray-200 dark:border-white/10 focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all font-mono text-xs"
                                 />
                              </div>
                            </div>

                            {/* Distância & Tempo (GastroFood) */}
                            <div className="flex flex-col sm:flex-row gap-4">
                              <div className="w-full sm:w-1/2">
                                 <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Distância (km)</label>
                                 <input 
                                   type="text" 
                                   value={currentAddress.Distancia || ''}
                                   onChange={e => updateActiveAddressField('Distancia', e.target.value)}
                                   placeholder="Ex: 2,5"
                                   className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-gray-200 dark:border-white/10 focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all text-xs"
                                 />
                              </div>
                              <div className="w-full sm:w-1/2">
                                 <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">Tempo de Entrega</label>
                                 <input 
                                   type="text" 
                                   value={currentAddress.Tempo || ''}
                                   onChange={e => updateActiveAddressField('Tempo', e.target.value)}
                                   placeholder="Ex: 10 mins"
                                   className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-gray-200 dark:border-white/10 focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all text-xs"
                                 />
                              </div>
                            </div>

                            {/* ID GastroFood */}
                            <div>
                              <label className="block text-xs font-medium text-gray-500 dark:text-[#8696a0] mb-1">ID GastroFood</label>
                              <div className="relative">
                                <Building2 size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                                <input 
                                  type="text" 
                                  value={formData.id_gastro_food || ''}
                                  onChange={e => setFormData({...formData, id_gastro_food: e.target.value})}
                                  className="w-full pl-10 pr-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-gray-200 dark:border-white/10 focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all font-mono text-xs"
                                  placeholder="9EA3F679-5565-4DA0-930F-0971A8B8A3CD"
                                />
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}
             </div>

            {/* Painel: Perfil de Compra & Memória Inteligente da IA (Luna) */}
            {!isGroupContact && (
              <div className="bg-white dark:bg-[#202c33] p-5 rounded-2xl border border-gray-100 dark:border-white/10 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 dark:border-white/5 pb-3">
                  <div>
                    <h3 className="text-sm font-extrabold text-[#00a884] uppercase tracking-wider flex items-center gap-1.5">
                      <Sparkles size={16} /> Perfil de Compra & Preferências (Memória da IA)
                    </h3>
                    <p className="text-xs text-gray-500 dark:text-[#8696a0] mt-0.5">
                      A IA Luna consulta automaticamente estes hábitos para não repetir perguntas desnecessárias ao cliente
                    </p>
                  </div>
                  {formData.customer_profile?.last_synced_at && (
                    <span className="text-[10px] font-semibold px-2.5 py-1 rounded-full bg-slate-100 dark:bg-[#111b21] text-slate-500 dark:text-[#8696a0]">
                      Atualizado em {new Date(formData.customer_profile.last_synced_at).toLocaleDateString('pt-BR')}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Modalidade Habitual */}
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-[#aebac1] mb-1.5">
                      <Truck size={14} className="text-[#00a884]" /> Modalidade Habitual (Entrega vs. Retirada)
                    </label>
                    <select
                      value={formData.customer_profile?.preferred_fulfillment || 'ask'}
                      onChange={(e) =>
                        updateProfileField({
                          preferred_fulfillment: e.target.value as 'delivery' | 'pickup' | 'ask',
                          preferred_fulfillment_source: 'manual'
                        })
                      }
                      className="w-full px-3.5 py-2.5 min-h-[44px] bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-xs font-semibold text-[#111b21] dark:text-[#e9edef] transition-all"
                    >
                      <option value="ask">🔄 Perguntar Entrega ou Retirada</option>
                      <option value="delivery">🛵 Sempre Entrega (Pular pergunta e seguir Entrega)</option>
                      <option value="pickup">🏪 Sempre Retirada na Loja</option>
                    </select>
                  </div>

                  {/* Hábito de Talheres Descartáveis */}
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-[#aebac1] mb-1.5">
                      <Utensils size={14} className="text-[#00a884]" /> Talheres Descartáveis
                    </label>
                    <select
                      value={formData.customer_profile?.cutlery_preference || 'ask'}
                      onChange={(e) =>
                        updateProfileField({
                          cutlery_preference: e.target.value as 'no_cutlery' | 'wants_cutlery' | 'ask',
                          cutlery_preference_source: 'manual'
                        })
                      }
                      className="w-full px-3.5 py-2.5 min-h-[44px] bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-xs font-semibold text-[#111b21] dark:text-[#e9edef] transition-all"
                    >
                      <option value="ask">🔄 Perguntar quando o prato exigir</option>
                      <option value="no_cutlery">🚫 Não costuma pedir talher (Seguir Sem Talher - Grátis)</option>
                      <option value="wants_cutlery">🍴 Costuma pedir talheres descartáveis</option>
                    </select>
                  </div>

                  {/* Forma de Pagamento Habitual */}
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-[#aebac1] mb-1.5">
                      <CircleDollarSign size={14} className="text-[#00a884]" /> Pagamento Habitual
                    </label>
                    <select
                      value={formData.customer_profile?.preferred_payment || ''}
                      onChange={(e) =>
                        updateProfileField({
                          preferred_payment: e.target.value,
                          preferred_payment_source: 'manual'
                        })
                      }
                      className="w-full px-3.5 py-2.5 min-h-[44px] bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-xs font-semibold text-[#111b21] dark:text-[#e9edef] transition-all"
                    >
                      <option value="">Não definido</option>
                      <option value="Pix">PIX</option>
                      <option value="Cartão de Crédito">Cartão de Crédito</option>
                      <option value="Cartão de Débito">Cartão de Débito</option>
                      <option value="Dinheiro">Dinheiro</option>
                    </select>
                  </div>

                  {/* Política de Confiança de Comprovante PIX */}
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-[#aebac1] mb-1.5">
                      <ShieldCheck size={14} className="text-[#00a884]" /> Regra de Comprovante PIX
                    </label>
                    <select
                      value={formData.customer_profile?.trusted_pix_override || 'auto'}
                      onChange={(e) =>
                        updateProfileField({
                          trusted_pix_override: e.target.value as 'auto' | 'force_trusted' | 'force_manual_validation'
                        })
                      }
                      className="w-full px-3.5 py-2.5 min-h-[44px] bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-xs font-semibold text-[#111b21] dark:text-[#e9edef] transition-all"
                    >
                      <option value="auto">⚡ Automático (&gt; 2 pedidos libera + imprime aviso no caixa)</option>
                      <option value="force_trusted">✅ Sempre confiar no comprovante + imprimir aviso</option>
                      <option value="force_manual_validation">🔒 Sempre aguardar operador validar comprovante</option>
                    </select>
                  </div>
                </div>

                {/* Observação Habitual de Entrega */}
                <div>
                  <label className="block text-xs font-semibold text-gray-600 dark:text-[#aebac1] mb-1.5">
                    Observação Habitual de Entrega (Ex: Portaria, Interfone, Recado para Motoboy)
                  </label>
                  <input
                    type="text"
                    value={formData.customer_profile?.delivery_instructions || ''}
                    onChange={(e) =>
                      updateProfileField({
                        delivery_instructions: e.target.value,
                        delivery_instructions_source: 'manual'
                      })
                    }
                    placeholder="Ex: Deixar na portaria / Interfone 14..."
                    className="w-full px-4 py-2.5 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-xs text-[#111b21] dark:text-[#e9edef] transition-all"
                  />
                </div>

                {/* Pratos Favoritos */}
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-gray-600 dark:text-[#aebac1]">
                    Pratos Mais Pedidos / Favoritos
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {(formData.customer_profile?.favorite_items || []).map((fav, idx) => (
                      <span
                        key={`fav-${idx}`}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20"
                      >
                        <ShoppingBag size={11} />
                        {fav}
                        <button
                          type="button"
                          onClick={() =>
                            updateProfileField({
                              favorite_items: (formData.customer_profile?.favorite_items || []).filter((_, i) => i !== idx)
                            })
                          }
                          className="hover:text-red-500"
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newFavoriteItem}
                      onChange={(e) => setNewFavoriteItem(e.target.value)}
                      placeholder="Adicionar prato favorito (ex: Omelete c/ Arroz, Feijão e Purê)..."
                      className="flex-1 px-3.5 py-2 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-xs text-[#111b21] dark:text-[#e9edef]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const v = newFavoriteItem.trim();
                        if (!v) return;
                        updateProfileField({
                          favorite_items: Array.from(new Set([...(formData.customer_profile?.favorite_items || []), v]))
                        });
                        setNewFavoriteItem('');
                      }}
                      className="px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold bg-[#00a884]/15 text-[#00a884] hover:bg-[#00a884]/25 transition-all active:scale-95"
                    >
                      + Adicionar
                    </button>
                  </div>
                </div>

                {/* Preferências de Preparo */}
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-gray-600 dark:text-[#aebac1]">
                    Preferências Conhecidas de Preparo & Gostos
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {(formData.customer_profile?.preparation_preferences || []).map((pref, idx) => (
                      <span
                        key={`prep-${idx}`}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20"
                      >
                        {pref}
                        <button
                          type="button"
                          onClick={() =>
                            updateProfileField({
                              preparation_preferences: (formData.customer_profile?.preparation_preferences || []).filter((_, i) => i !== idx)
                            })
                          }
                          className="hover:text-red-500"
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newPrepPreference}
                      onChange={(e) => setNewPrepPreference(e.target.value)}
                      placeholder="Adicionar preferência (ex: Omelete bem passada, sem tomate e bastante queijo)..."
                      className="flex-1 px-3.5 py-2 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-xs text-[#111b21] dark:text-[#e9edef]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const v = newPrepPreference.trim();
                        if (!v) return;
                        updateProfileField({
                          preparation_preferences: Array.from(new Set([...(formData.customer_profile?.preparation_preferences || []), v]))
                        });
                        setNewPrepPreference('');
                      }}
                      className="px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400 hover:bg-amber-500/25 transition-all active:scale-95"
                    >
                      + Adicionar
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Painel: Histórico de Pedidos Recentes */}
            {!isGroupContact && (
              <div className="bg-white dark:bg-[#202c33] p-5 rounded-2xl border border-gray-100 dark:border-white/10 shadow-sm space-y-3">
                <div className="flex items-center justify-between border-b border-gray-100 dark:border-white/5 pb-2.5">
                  <h3 className="text-sm font-extrabold text-[#00a884] uppercase tracking-wider flex items-center gap-1.5">
                    <History size={16} /> Histórico de Pedidos Recentes
                  </h3>
                  <span className="text-xs font-bold text-slate-500 dark:text-[#8696a0]">
                    {(formData.customer_profile?.recent_orders || []).length} listado(s)
                  </span>
                </div>

                {Array.isArray(formData.customer_profile?.recent_orders) && formData.customer_profile.recent_orders.length > 0 ? (
                  <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1 custom-scrollbar">
                    {formData.customer_profile.recent_orders.map((ord, idx) => (
                      <div
                        key={`ord-${ord.order_number}-${idx}`}
                        className="p-3.5 rounded-xl bg-[#f0f2f5]/80 dark:bg-[#111b21]/80 border border-black/5 dark:border-white/5 flex flex-col gap-1.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded-md text-xs font-black bg-[#00a884]/15 text-[#00a884]">
                              #{ord.order_number || idx + 1}
                            </span>
                            <span className="text-xs font-semibold text-slate-500 dark:text-[#8696a0]">
                              {ord.date ? new Date(ord.date).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '-'}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200/70 dark:bg-white/10 text-slate-700 dark:text-slate-300">
                              {ord.fulfillment === 'pickup' ? '🏪 Retirada' : '🛵 Entrega'}
                            </span>
                            {ord.payment_method && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                                {ord.payment_method}
                              </span>
                            )}
                          </div>
                          <span className="text-sm font-black text-slate-900 dark:text-white">
                            R$ {Number(ord.total || 0).toFixed(2).replace('.', ',')}
                          </span>
                        </div>
                        <p className="text-xs font-bold text-slate-800 dark:text-slate-200">
                          {ord.items_summary}
                        </p>
                        {ord.notes && (
                          <p className="text-[11px] text-amber-700 dark:text-amber-300/90 italic">
                            Obs: {ord.notes}
                          </p>
                        )}
                        {ord.address_summary && (
                          <p className="text-[11px] text-slate-500 dark:text-[#8696a0] flex items-center gap-1">
                            <MapPin size={11} className="shrink-0" /> {ord.address_summary}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-6 px-4 rounded-xl bg-[#f0f2f5]/60 dark:bg-[#111b21]/60 border border-dashed border-gray-300 dark:border-white/10 text-center space-y-2">
                    <ShoppingBag size={24} className="mx-auto text-slate-400" />
                    <p className="text-xs font-medium text-slate-500 dark:text-[#8696a0]">
                      Nenhum pedido sincronizado na ficha ainda. Assim que o cliente pedir (ou ao clicar abaixo), o histórico e os gostos aparecerão aqui.
                    </p>
                    {contactData?.id && (
                      <button
                        type="button"
                        onClick={() => handleSyncCustomerProfile(false)}
                        disabled={isSyncingProfile}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#00a884]/15 text-[#00a884] hover:bg-[#00a884]/25 transition-all active:scale-95"
                      >
                        <RefreshCw size={13} className={cn(isSyncingProfile && "animate-spin")} />
                        {isSyncingProfile ? 'Buscando pedidos...' : 'Buscar Histórico no GastroFood & Chat'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Notas Rápidas */}
            <div className="bg-white dark:bg-[#202c33] p-5 rounded-2xl border border-gray-100 dark:border-white/5 shadow-sm">
               <h3 className="text-sm font-semibold text-[#00a884] uppercase tracking-wider mb-2">Anotações Internas</h3>
               <textarea
                 value={formData.notes}
                 onChange={e => setFormData({...formData, notes: e.target.value})}
                 rows={3}
                 className="w-full px-4 py-3 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all resize-none"
                 placeholder="Digite aqui anotações ou observações úteis sobre este contato..."
               />
            </div>
            
          </form>
        </div>

        <div className="p-4 bg-white dark:bg-[#202c33] border-t border-gray-200 dark:border-white/5 flex justify-end gap-3 flex-shrink-0">
          <button 
            type="button" 
            onClick={onClose}
            className="px-6 py-2.5 rounded-full text-sm font-bold text-[#54656f] dark:text-[#aebac1] hover:bg-gray-100 dark:hover:bg-white/5 transition-colors"
          >
            Cancelar
          </button>
          <button 
            type="button"
            onClick={() => handleSubmit()}
            disabled={!formData.name.trim() || isSaving}
            className="flex-1 px-4 py-2 bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 text-white font-medium rounded-xl transition-colors min-h-[44px] flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSaving ? 'Salvando...' : 'Salvar Alterações'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface DeleteModalProps extends BaseModalProps {
  contactName: string;
  onConfirm: () => void;
}

export function DeleteModal({ isOpen, onClose, contactName, onConfirm }: DeleteModalProps) {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 backdrop-blur-md animate-in fade-in duration-200" onClick={onClose}>
      <div 
        className="bg-white dark:bg-[#202c33] border border-white/20 dark:border-white/5 rounded-3xl p-6 w-[90%] max-w-sm shadow-2xl relative overflow-hidden animate-in zoom-in-95 duration-200"
        onClick={e => e.stopPropagation()}
      >
        <div className="absolute top-0 left-0 w-full h-1 bg-red-500"></div>
        <div className="flex items-center gap-3 mb-4 mt-2">
          <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-500/20 flex items-center justify-center shrink-0">
            <AlertCircle size={24} className="text-red-500" />
          </div>
          <h2 className="text-xl font-bold text-[#111b21] dark:text-[#e9edef]">
            Excluir Conversa?
          </h2>
        </div>
        
        <p className="text-sm text-[#54656f] dark:text-[#8696a0] mb-6 leading-relaxed">
          Tem certeza que deseja apagar a conversa com <strong className="text-[#111b21] dark:text-[#e9edef]">{contactName}</strong>? Isso apagará o histórico local e do banco de dados definitivamente. Esta ação não pode ser desfeita.
        </p>
        
        <div className="flex flex-col-reverse sm:flex-row justify-end gap-3">
          <button 
            type="button" 
            onClick={onClose}
            className="px-5 py-2.5 rounded-full text-sm font-semibold text-[#54656f] dark:text-[#aebac1] hover:bg-gray-100 dark:hover:bg-white/5 transition-colors"
          >
            Cancelar
          </button>
          <button 
            type="button"
            onClick={() => {
              onConfirm();
              onClose();
            }}
            className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-full text-sm font-semibold bg-red-500 hover:bg-red-600 text-white shadow-md transition-all active:scale-95"
          >
            <Trash2 size={16} /> Sim, Excluir
          </button>
        </div>
      </div>
    </div>
  );
}

// -- Nova Conversa Modal
export interface NewChatModalProps extends BaseModalProps {
  contacts: any[];
  instances?: { id: string; display_name: string; color: string }[];
  defaultInstanceId?: string | null;
  onStartChat: (contactId: string, instanceId: string) => void;
  onStartNewNumber?: (phone: string, instanceId: string) => void;
}

export function NewChatModal({ isOpen, onClose, contacts, instances = [], defaultInstanceId, onStartChat, onStartNewNumber }: NewChatModalProps) {
  const [search, setSearch] = useState('');
  const [directNumber, setDirectNumber] = useState('');
  const [selectedInstance, setSelectedInstance] = useState<string>('');
  const [showDirectMessage, setShowDirectMessage] = useState(false);

  useEffect(() => {
    if (isOpen) {
      if (defaultInstanceId && instances.find(i => i.id === defaultInstanceId)) {
        setSelectedInstance(defaultInstanceId);
      } else if (instances.length > 0 && !selectedInstance) {
        setSelectedInstance(instances[0].id);
      }
    }
  }, [isOpen, instances, defaultInstanceId]);

  // Limpa a busca ao fechar
  useEffect(() => {
     if (!isOpen) {
       setSearch('');
       setDirectNumber('');
       setShowDirectMessage(false);
     }
  }, [isOpen]);

  if (!isOpen) return null;

  const filtered = contacts.filter(c => 
    c.name?.toLowerCase().includes(search.toLowerCase()) || 
    c.whatsapp_jid?.includes(search)
  );

  const cleanSearchNum = search.replace(/\D/g, '');
  const isSearchNumber = cleanSearchNum.length >= 8;

  const handleDirectNumberSubmit = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const cleanDirect = directNumber.replace(/\D/g, '');
      if (cleanDirect.length >= 8 && selectedInstance && onStartNewNumber) {
        onStartNewNumber(cleanDirect, selectedInstance);
        onClose();
      }
    }
  };

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 backdrop-blur-sm animate-in fade-in duration-200" onClick={onClose}>
      <div 
        className="bg-white dark:bg-[#202c33] border border-white/20 dark:border-white/5 rounded-3xl p-6 w-[90%] max-w-md shadow-2xl flex flex-col max-h-[80vh] animate-in zoom-in-95 duration-200"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-bold text-[#111b21] dark:text-[#e9edef] flex items-center gap-2">
            Nova Conversa
          </h2>
          <button onClick={onClose} className="p-1 rounded-full hover:bg-gray-100 dark:hover:bg-white/5 transition-colors">
            <X size={20} className="text-gray-500" />
          </button>
        </div>
        
        {instances.length > 0 && (
          <div className="mb-4">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Selecione a Caixa (Remetente)
            </label>
            <select
              value={selectedInstance}
              onChange={(e) => setSelectedInstance(e.target.value)}
              className="w-full px-4 py-3 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all appearance-none cursor-pointer"
            >
              <option value="" disabled>Selecione uma caixa...</option>
              {instances.map(inst => (
                <option key={inst.id} value={inst.id}>
                  {inst.display_name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex gap-2 mb-4">
          <div className="relative flex-1">
            <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
            <input 
              type="text" 
              placeholder="Pesquisar contatos..." 
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full pl-11 pr-4 py-3 bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all"
              autoFocus
            />
          </div>
          <button
            onClick={() => setShowDirectMessage(!showDirectMessage)}
            className={`px-4 rounded-xl flex items-center justify-center transition-all ${showDirectMessage ? 'bg-[#00a884] text-white shadow-md' : 'bg-[#f0f2f5] dark:bg-[#111b21] text-gray-500 hover:text-[#00a884] hover:bg-[#00a884]/10 border border-transparent'}`}
            title="Enviar Mensagem Direta"
          >
            <MessageSquarePlus size={20} />
          </button>
        </div>

        {showDirectMessage && (
          <div className="mb-4 bg-[#f0f2f5]/50 dark:bg-[#111b21]/50 p-4 rounded-xl border border-dashed border-[#00a884]/30 animate-in fade-in slide-in-from-top-2 duration-200">
            <label className="block text-sm font-medium text-[#00a884] mb-2 flex items-center gap-2">
              <MessageSquare size={16} />
              Enviar Mensagem Direta
            </label>
            <input 
              type="text" 
              placeholder="Ex: 11999999999 + Enter" 
              value={directNumber}
              onChange={e => setDirectNumber(e.target.value)}
              onKeyDown={handleDirectNumberSubmit}
              className="w-full px-4 py-3 bg-white dark:bg-[#2a3942] border border-transparent focus:border-[#00a884]/50 rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all font-mono"
            />
            <p className="text-xs text-gray-500 dark:text-[#8696a0] mt-2">
              Cole ou digite o número (com DDD) e pressione Enter para conversar.
            </p>
          </div>
        )}

        <div className="flex-1 overflow-y-auto pr-2 custom-scrollbar flex flex-col gap-2">
          {isSearchNumber && onStartNewNumber && (
             <div 
               onClick={() => { 
                  if (!selectedInstance) return;
                  onStartNewNumber(cleanSearchNum, selectedInstance); 
                  onClose(); 
               }}
               className={`flex items-center gap-3 p-3 rounded-xl transition-colors border border-dashed border-emerald-500/50 ${!selectedInstance ? 'opacity-50 cursor-not-allowed' : 'hover:bg-emerald-50 dark:hover:bg-emerald-900/20 cursor-pointer'}`}
             >
               <div className="w-12 h-12 rounded-full bg-emerald-100 dark:bg-emerald-900/50 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                  <MessageSquare size={20} />
               </div>
               <div className="flex flex-col flex-1 min-w-0">
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400 truncate">Conversar com {search}</span>
                  <span className="text-sm text-emerald-600/70 dark:text-emerald-400/70 truncate">Adicionar novo contato não salvo</span>
               </div>
             </div>
          )}
          
          {filtered.length === 0 && !isSearchNumber && (
             <div className="text-center text-sm text-gray-500 py-8">Nenhum contato encontrado.</div>
          )}
          
          {filtered.map(c => (
             <div 
               key={c.id} 
               onClick={() => { 
                   if (!selectedInstance) return;
                   const realId = c.id && typeof c.id === 'string' && c.id.includes('_') ? c.id.split('_')[0] : c.id;
                   const targetCompositeId = selectedInstance ? `${realId}_${selectedInstance}` : c.id;
                   onStartChat(targetCompositeId, selectedInstance); 
                   onClose(); 
                }}
               className={`flex items-center gap-3 p-3 rounded-xl transition-colors ${!selectedInstance ? 'opacity-50 cursor-not-allowed' : 'hover:bg-[#f0f2f5] dark:hover:bg-[#111b21] cursor-pointer'}`}
             >
               <img src={c.avatar} alt={c.name} className="w-12 h-12 rounded-full object-cover shadow-sm bg-gray-200" />
               <div className="flex flex-col flex-1 min-w-0">
                  <span className="font-semibold text-[#111b21] dark:text-[#e9edef] truncate">{c.custom_name || c.name || c.push_name || c.phone}</span>
                  <span className="text-sm text-gray-500 truncate">{c.whatsapp_jid}</span>
               </div>
             </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export interface BlockModalProps extends BaseModalProps {
  contactName: string;
  isBlocked: boolean;
  onConfirm: () => void | Promise<void>;
}

export function BlockModal({ isOpen, onClose, contactName, isBlocked, onConfirm }: BlockModalProps) {
  const [isProcessing, setIsProcessing] = useState(false);

  if (!isOpen) return null;

  const handleConfirm = async () => {
    try {
      setIsProcessing(true);
      await onConfirm();
    } finally {
      setIsProcessing(false);
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 backdrop-blur-md animate-in fade-in duration-200" onClick={onClose}>
      <div 
        className="bg-white dark:bg-[#202c33] border border-white/20 dark:border-white/5 rounded-3xl p-6 w-[90%] max-w-sm shadow-2xl relative overflow-hidden animate-in zoom-in-95 duration-200"
        onClick={e => e.stopPropagation()}
      >
        <div className={`absolute top-0 left-0 w-full h-1 ${isBlocked ? 'bg-emerald-500' : 'bg-red-500'}`}></div>
        <div className="flex items-center gap-3 mb-4 mt-2">
          <div className={`w-12 h-12 rounded-full flex items-center justify-center shrink-0 ${isBlocked ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-500' : 'bg-red-100 dark:bg-red-500/20 text-red-500'}`}>
            {isBlocked ? <CheckCircle2 size={24} /> : <AlertCircle size={24} />}
          </div>
          <h2 className="text-xl font-bold text-[#111b21] dark:text-[#e9edef]">
            {isBlocked ? "Desbloquear Contato?" : "Bloquear Contato?"}
          </h2>
        </div>
        
        <p className="text-sm text-[#54656f] dark:text-[#8696a0] mb-6 leading-relaxed">
          {isBlocked ? (
            <>Tem certeza que deseja desbloquear <strong className="text-[#111b21] dark:text-[#e9edef]">{contactName}</strong>? Você voltará a receber mensagens desta pessoa.</>
          ) : (
            <>Tem certeza que deseja bloquear <strong className="text-[#111b21] dark:text-[#e9edef]">{contactName}</strong>? Você deixará de receber mensagens desta pessoa.</>
          )}
        </p>
        
        <div className="flex flex-col-reverse sm:flex-row justify-end gap-3">
          <button 
            type="button" 
            onClick={onClose}
            disabled={isProcessing}
            className="px-5 py-2.5 rounded-full text-sm font-semibold text-[#54656f] dark:text-[#aebac1] hover:bg-gray-100 dark:hover:bg-white/5 transition-colors disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            onClick={handleConfirm}
            disabled={isProcessing}
            className={`flex items-center justify-center gap-2 px-5 py-2.5 rounded-full text-sm font-semibold text-white shadow-md transition-all active:scale-95 disabled:opacity-70 disabled:cursor-not-allowed ${isBlocked ? "bg-emerald-500 hover:bg-emerald-600" : "bg-red-500 hover:bg-red-600"}`}
          >
            {isProcessing ? (
              <Loader2 size={16} className="animate-spin" />
            ) : isBlocked ? (
              <CheckCircle2 size={16} />
            ) : (
              <ShieldAlert size={16} />
            )}
            {isProcessing ? "Processando..." : (isBlocked ? "Sim, Desbloquear" : "Sim, Bloquear")}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface ContactLabelsModalProps {
  isOpen: boolean;
  onClose: () => void;
  contactId: string;
  contactName: string;
}

export function ContactLabelsModal({ isOpen, onClose, contactId, contactName }: ContactLabelsModalProps) {
  const { tenantLabels, contact, assignLabelToConversation, removeLabelFromConversation } = useChatStore(
    useShallow(s => ({
      tenantLabels: s.tenantLabels,
      contact: s.contacts.find(c => c.id === contactId),
      assignLabelToConversation: s.assignLabelToConversation,
      removeLabelFromConversation: s.removeLabelFromConversation
    }))
  );
  const contactLabels = contact?.conv_labels || [];

  const [activeLabels, setActiveLabels] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (isOpen) {
      const currentLabels = contact?.conv_labels || [];
      setActiveLabels(currentLabels.map((l: any) => l.id));
      setSearchQuery('');
    }
  }, [isOpen, contactId]);

  const toggleLabel = (labelId: string) => {
    setActiveLabels(prev => 
      prev.includes(labelId) ? prev.filter(id => id !== labelId) : [...prev, labelId]
    );
  };

  const filteredLabels = tenantLabels.filter(label => 
    label.name?.toLowerCase().includes(searchQuery.toLowerCase().trim())
  );

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const originalLabels = contactLabels.map((l: any) => l.id);
      const toAdd = activeLabels.filter(id => !originalLabels.includes(id));
      const toRemove = originalLabels.filter(id => !activeLabels.includes(id));

      for (const id of toAdd) {
        await assignLabelToConversation(contactId, id);
      }
      for (const id of toRemove) {
        await removeLabelFromConversation(contactId, id);
      }
    } catch(e) {
      console.error(e);
    } finally {
      setIsSaving(false);
      onClose();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm animate-in fade-in duration-200" onClick={onClose} />
      
      <div className="relative w-full max-w-sm bg-white dark:bg-[#182229] border border-black/5 dark:border-[#2a3942] rounded-3xl shadow-2xl p-6 animate-in zoom-in-95 slide-in-from-bottom-10 duration-300">
        <div className="flex items-center justify-between gap-3 mb-5">
          <div className="p-2.5 rounded-full bg-blue-50 dark:bg-blue-500/10 text-blue-500">
            <Tag size={20} />
          </div>
          <button onClick={onClose} className="p-2 text-gray-400 hover:bg-black/5 dark:hover:bg-white/5 rounded-full transition-colors">
            <X size={18} />
          </button>
        </div>
        
        <h2 className="text-xl font-bold text-[#111b21] dark:text-white tracking-tight leading-tight">Atribuir Etiquetas</h2>
        <p className="text-sm text-[#54656f] dark:text-[#8696a0] mt-1 mb-4">
          Selecione as etiquetas para <strong className="text-[#111b21] dark:text-[#e9edef]">{contactName}</strong>
        </p>

        {/* Barra de Pesquisa de Etiquetas */}
        <div className="relative mb-4 w-full">
          <Search size={15} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 dark:text-[#8696a0]" />
          <input
            type="text"
            placeholder="Pesquisar etiquetas..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-11 pr-4 py-2.5 bg-[#f0f2f5] dark:bg-[#202c33] border border-transparent focus:border-[#00a884]/50 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-xs text-[#111b21] dark:text-[#e9edef] transition-all placeholder:text-gray-400 dark:placeholder:text-[#8696a0] shadow-inner"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-red-500 transition-colors"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div className="flex flex-col gap-2 max-h-60 overflow-y-auto styled-scrollbar pr-2 mb-6">
            {tenantLabels.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-6 text-center animate-in fade-in zoom-in-95 duration-200">
                <div className="w-14 h-14 mb-4 rounded-full bg-blue-50 dark:bg-blue-500/10 flex items-center justify-center">
                  <Tag size={24} className="text-blue-500" />
                </div>
                <h3 className="text-base font-semibold text-[#111b21] dark:text-[#e9edef]">Sem etiquetas criadas</h3>
                <p className="text-xs text-[#54656f] dark:text-[#8696a0] mt-1.5 max-w-[220px]">
                  Crie etiquetas personalizadas nas configurações para categorizar e filtrar seus contatos.
                </p>
                <a href="/settings/labels" onClick={onClose} className="mt-5 px-5 py-2 text-xs font-semibold text-blue-600 bg-blue-50 hover:bg-blue-100 dark:text-blue-400 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 rounded-full transition-colors flex items-center gap-1.5">
                  <Edit2 size={12} /> Gerenciar Etiquetas
                </a>
              </div>
            ) : filteredLabels.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-center animate-in fade-in zoom-in-95 duration-200">
                <div className="w-12 h-12 mb-3 rounded-full bg-[#f0f2f5] dark:bg-white/5 flex items-center justify-center text-gray-400 dark:text-[#8696a0]">
                  <Search size={18} />
                </div>
                <h3 className="text-sm font-semibold text-[#111b21] dark:text-[#e9edef]">Sem etiquetas</h3>
                <p className="text-xs text-[#54656f] dark:text-[#8696a0] mt-1">
                  Nenhuma etiqueta combina com "{searchQuery}".
                </p>
              </div>
            ) : (
              filteredLabels.map(label => {
                const isActive = activeLabels.includes(label.id);
                const isHex = label.color?.startsWith('#');
                return (
                  <label key={label.id} className="flex items-center gap-3 p-3 rounded-2xl hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer transition-colors border border-transparent hover:border-black/5 dark:hover:border-white/5">
                     <div className="relative flex items-center justify-center w-5 h-5 rounded border border-[#54656f] dark:border-[#8696a0] bg-transparent overflow-hidden shrink-0">
                       <input 
                         type="checkbox" 
                         checked={isActive} 
                         onChange={() => toggleLabel(label.id)}
                         className="opacity-0 absolute inset-0 cursor-pointer"
                       />
                       {isActive && <div className="absolute inset-0 bg-[#00a884] flex items-center justify-center"><Check size={12} className="text-white" /></div>}
                     </div>
                     <div className="flex-1 flex items-center gap-2">
                       <span className={cn("w-2.5 h-2.5 rounded-full shadow-inner shrink-0", !isHex && label.color)} style={isHex ? { backgroundColor: label.color } : undefined}></span>
                       <span className="text-sm font-medium text-[#3b4a54] dark:text-[#d1d7db] leading-none">{label.name}</span>
                     </div>
                  </label>
                );
              })
            )}
        </div>

        <div className="flex items-center justify-between mt-2 pt-4 border-t border-black/5 dark:border-white/5">
          <a href="/settings/labels" className="text-sm font-medium text-blue-500 hover:text-blue-600 transition-colors flex items-center gap-1.5">
             <Edit2 size={14} /> Editar
          </a>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-5 py-2 rounded-full text-sm font-medium text-[#54656f] dark:text-[#aebac1] hover:bg-black/5 dark:hover:bg-white/5 transition-colors">
              Cancelar
            </button>
            <button 
              onClick={handleSave}
              disabled={isSaving}
              className="flex items-center justify-center min-w-[90px] px-5 py-2 rounded-full text-sm font-semibold bg-[#00a884] hover:bg-emerald-600 text-white shadow-[0_4px_14px_0_rgba(0,168,132,0.39)] transition-all disabled:opacity-50"
            >
              {isSaving ? <Loader2 size={16} className="animate-spin" /> : "Salvar"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// -- Encaminhar Mensagem Modal
export interface ForwardMessageModalProps extends BaseModalProps {
  contacts: any[];
  onForward: (target: any) => Promise<void> | void;
  messagePreview?: string;
  message?: any;
  activeInstanceId?: string;
}

function normalizeForwardText(val: string | null | undefined): string {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function normalizePhoneCanonicalKey(phone?: string | null, jid?: string | null): string {
  const rawJid = String(jid || '').trim();
  if (rawJid.endsWith('@g.us')) {
    return `group:${rawJid}`;
  }
  const digits = String(phone || rawJid.split('@')[0] || '').replace(/\D/g, '');
  if (!digits) return '';
  // Normaliza números brasileiros com ou sem DDI 55 e 9º dígito para evitar duplicatas como Daniela Clemente 3x
  if (digits.startsWith('55') && digits.length >= 12) {
    return digits;
  }
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

function formatForwardPhoneDisplay(phone?: string | null, jid?: string | null): string {
  if (String(jid || '').endsWith('@g.us')) return 'Grupo de WhatsApp';
  const digits = String(phone || String(jid || '').split('@')[0] || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    const ddd = digits.slice(2, 4);
    const local = digits.slice(4);
    return local.length === 9
      ? `(${ddd}) ${local.slice(0, 5)}-${local.slice(5)}`
      : `(${ddd}) ${local.slice(0, 4)}-${local.slice(4)}`;
  }
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return digits;
}

function ForwardContactAvatar({ name, avatar, isGroup }: { name: string; avatar?: string | null; isGroup?: boolean }) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatar]);

  const initials = useMemo(() => {
    const clean = String(name || '').replace(/[^\p{L}\p{N}\s]/gu, '').trim();
    if (!clean) return isGroup ? 'GP' : 'CT';
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase();
  }, [name, isGroup]);

  const validAvatar = avatar && !imgFailed && /^https?:\/\//i.test(avatar) && !avatar.includes('ui-avatars.com');

  if (validAvatar) {
    return (
      <img
        src={avatar!}
        alt={name}
        onError={() => setImgFailed(true)}
        className="w-11 h-11 rounded-full object-cover shadow-sm bg-[#202c33] shrink-0 border border-white/10"
      />
    );
  }

  return (
    <div className={cn(
      'w-11 h-11 rounded-full flex items-center justify-center font-bold text-sm shrink-0 shadow-sm border border-white/10',
      isGroup
        ? 'bg-gradient-to-br from-indigo-500/30 to-purple-600/30 text-indigo-300'
        : 'bg-gradient-to-br from-emerald-500/30 to-teal-600/30 text-emerald-300'
    )}>
      {isGroup ? <Users size={18} /> : initials}
    </div>
  );
}

export function ForwardMessageModal({
  isOpen,
  onClose,
  contacts,
  onForward,
  messagePreview,
  message,
  activeInstanceId
}: ForwardMessageModalProps) {
  const tenantInfo = useChatStore(state => state.tenantInfo);
  const rawInstances = useChatStore(state => state.rawInstances);
  const activeChannelFilter = useChatStore(state => state.activeChannelFilter);
  const connectedInstanceName = useChatStore(state => state.connectedInstanceName);

  const [search, setSearch] = useState('');
  const [filterScope, setFilterScope] = useState<'all' | 'same_inbox' | 'contacts' | 'groups'>('all');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [remoteContacts, setRemoteContacts] = useState<any[]>([]);
  const [isSearchingDb, setIsSearchingDb] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Caixas disponíveis do tenant atual
  const availableInstances = useMemo(() => {
    const list = Array.isArray(rawInstances) ? rawInstances : [];
    const currentTenantId = tenantInfo?.id;
    return list.filter((inst: any) => {
      if (currentTenantId && inst.tenant_id && inst.tenant_id !== currentTenantId) return false;
      return inst.status === 'connected' || inst.status === 'connected_local' || inst.id === activeInstanceId;
    });
  }, [rawInstances, tenantInfo?.id, activeInstanceId]);

  const defaultSendingInstance = useMemo(() => {
    const candidates = [activeInstanceId, activeChannelFilter, connectedInstanceName];
    for (const cand of candidates) {
      if (!cand || cand === 'all' || cand === 'default') continue;
      const byId = availableInstances.find((i: any) => i.id === cand || i.display_name === cand || i.whatsapp_name === cand);
      if (byId) return byId.id;
      return cand;
    }
    return availableInstances[0]?.id || '';
  }, [activeInstanceId, activeChannelFilter, connectedInstanceName, availableInstances]);

  const [selectedInstanceId, setSelectedInstanceId] = useState<string>(defaultSendingInstance);

  useEffect(() => {
    if (isOpen) {
      setSearch('');
      setFilterScope('all');
      setSelectedKeys([]);
      setRemoteContacts([]);
      setErrorMsg(null);
      setSelectedInstanceId(defaultSendingInstance);
    }
  }, [isOpen, defaultSendingInstance]);

  // Busca híbrida no Supabase (tabela contacts da empresa atual) ao digitar >= 2 caracteres
  useEffect(() => {
    if (!isOpen || !tenantInfo?.id) return;
    const q = search.trim();
    if (q.length < 2) {
      setRemoteContacts([]);
      setIsSearchingDb(false);
      return;
    }

    let cancelled = false;
    setIsSearchingDb(true);
    const timer = setTimeout(async () => {
      try {
        const { supabase } = await import('../services/supabase');
        const safeQ = q.replace(/[%_,()]/g, ' ').trim();
        const digitsOnly = q.replace(/\D/g, '');
        const orClauses = [
          `name.ilike.%${safeQ}%`,
          `custom_name.ilike.%${safeQ}%`,
          `fantasy_name.ilike.%${safeQ}%`
        ];
        if (digitsOnly.length >= 3) {
          orClauses.push(`phone.ilike.%${digitsOnly}%`);
        }

        const { data } = await supabase
          .from('contacts')
          .select('id, name, custom_name, fantasy_name, phone, whatsapp_jid, profile_picture_url, instance_id, tenant_id, tags')
          .eq('tenant_id', tenantInfo.id)
          .or(orClauses.join(','))
          .limit(40);

        if (!cancelled && Array.isArray(data)) {
          setRemoteContacts(data);
        }
      } catch (err) {
        console.warn('[ForwardMessageModal] Aviso na busca remota de contatos:', err);
      } finally {
        if (!cancelled) setIsSearchingDb(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, search, tenantInfo?.id]);

  // Consolidação e Deduplicação estrita por telefone/JID (elimina contatos repetidos em múltiplas caixas)
  const unifiedContacts = useMemo(() => {
    const map = new Map<string, any>();
    const currentTenantId = tenantInfo?.id;

    const extractInstId = (c: any): string => {
      if (c.instance_id && c.instance_id !== 'default' && c.instance_id !== 'all') return String(c.instance_id);
      const rawId = String(c.id || '');
      const idx = rawId.indexOf('_');
      return idx > 0 ? rawId.slice(idx + 1) : '';
    };

    // 1. Conversas em memória (ordenadas das mais recentes para as mais antigas)
    for (const c of contacts || []) {
      if (!c) continue;
      if (currentTenantId && c.tenant_id && c.tenant_id !== currentTenantId) continue;

      const jid = c.whatsapp_jid || '';
      const isGroup = String(jid).endsWith('@g.us') || Boolean(c.is_group);
      const canonicalKey = normalizePhoneCanonicalKey(c.phone, jid) || `id:${c.contact_id || c.id}`;
      const cInstId = extractInstId(c);
      const isOnSendingBox = Boolean(selectedInstanceId && cInstId === selectedInstanceId);
      const displayName = (c.custom_name || c.name || c.push_name || c.fantasy_name || formatForwardPhoneDisplay(c.phone, jid) || 'Contato').trim();
      const avatarUrl = c.avatar || c.profile_picture_url || null;
      const lastTs = c.last_message_at ? new Date(c.last_message_at).getTime() : (c.updated_at ? new Date(c.updated_at).getTime() : 0);

      const existing = map.get(canonicalKey);
      if (!existing) {
        map.set(canonicalKey, {
          key: canonicalKey,
          id: c.id,
          contactId: c.contact_id || String(c.id || '').split('_')[0],
          name: displayName,
          custom_name: c.custom_name || null,
          fantasy_name: c.fantasy_name || null,
          phone: c.phone || String(jid).split('@')[0] || '',
          whatsapp_jid: jid || '',
          avatar: avatarUrl,
          isGroup,
          isSameInbox: isOnSendingBox,
          tags: Array.isArray(c.tags) ? c.tags : [],
          lastTs: isNaN(lastTs) ? 0 : lastTs
        });
      } else {
        // Mescla inteligente: prioriza o ID da caixa selecionada para envio, preserva o melhor nome e avatar válido
        if (isOnSendingBox && !existing.isSameInbox) {
          existing.id = c.id;
          existing.isSameInbox = true;
        }
        if (c.custom_name && !existing.custom_name) {
          existing.custom_name = c.custom_name;
          existing.name = c.custom_name;
        } else if ((!existing.name || /^\d+$/.test(existing.name.replace(/\D/g, ''))) && displayName && !/^\d+$/.test(displayName)) {
          existing.name = displayName;
        }
        if (!existing.avatar && avatarUrl) {
          existing.avatar = avatarUrl;
        }
        if (!isNaN(lastTs) && lastTs > existing.lastTs) {
          existing.lastTs = lastTs;
        }
        if (Array.isArray(c.tags) && c.tags.length > existing.tags.length) {
          existing.tags = c.tags;
        }
      }
    }

    // 2. Contatos buscados diretamente do banco Supabase (caso não tenham conversa aberta na memória)
    for (const rc of remoteContacts) {
      if (!rc) continue;
      const jid = rc.whatsapp_jid || '';
      const isGroup = String(jid).endsWith('@g.us');
      const canonicalKey = normalizePhoneCanonicalKey(rc.phone, jid) || `id:${rc.id}`;
      const isOnSendingBox = Boolean(selectedInstanceId && rc.instance_id === selectedInstanceId);
      const displayName = (rc.custom_name || rc.name || rc.fantasy_name || formatForwardPhoneDisplay(rc.phone, jid) || 'Contato').trim();

      const existing = map.get(canonicalKey);
      if (!existing) {
        map.set(canonicalKey, {
          key: canonicalKey,
          id: rc.id,
          contactId: rc.id,
          name: displayName,
          custom_name: rc.custom_name || null,
          fantasy_name: rc.fantasy_name || null,
          phone: rc.phone || String(jid).split('@')[0] || '',
          whatsapp_jid: jid || '',
          avatar: rc.profile_picture_url || null,
          isGroup,
          isSameInbox: isOnSendingBox,
          tags: Array.isArray(rc.tags) ? rc.tags : [],
          lastTs: 0
        });
      } else {
        if (!existing.avatar && rc.profile_picture_url) existing.avatar = rc.profile_picture_url;
        if (rc.custom_name && !existing.custom_name) {
          existing.custom_name = rc.custom_name;
          existing.name = rc.custom_name;
        }
        if (isOnSendingBox) existing.isSameInbox = true;
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.isSameInbox !== b.isSameInbox && !search.trim()) {
        return a.isSameInbox ? -1 : 1;
      }
      if (b.lastTs !== a.lastTs) return b.lastTs - a.lastTs;
      return a.name.localeCompare(b.name, 'pt-BR');
    });
  }, [contacts, remoteContacts, tenantInfo?.id, selectedInstanceId, search]);

  // Aplicação dos filtros rápidos + busca sem acentos + busca por dígitos do telefone
  const filteredContacts = useMemo(() => {
    const normQuery = normalizeForwardText(search);
    const queryDigits = search.replace(/\D/g, '');

    return unifiedContacts.filter(item => {
      if (filterScope === 'same_inbox' && !item.isSameInbox) return false;
      if (filterScope === 'contacts' && item.isGroup) return false;
      if (filterScope === 'groups' && !item.isGroup) return false;

      if (!normQuery) return true;

      const hayName = normalizeForwardText(`${item.custom_name || ''} ${item.name || ''} ${item.fantasy_name || ''} ${(item.tags || []).join(' ')}`);
      if (hayName.includes(normQuery)) return true;

      if (queryDigits.length >= 2) {
        const phoneDigits = String(item.phone || item.whatsapp_jid || '').replace(/\D/g, '');
        if (phoneDigits.includes(queryDigits)) return true;
      }

      return false;
    });
  }, [unifiedContacts, filterScope, search]);

  // Suporte a envio direto para número digitado que ainda não esteja salvo na agenda
  const directTypedPhoneTarget = useMemo(() => {
    const digits = search.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 13) return null;
    const canonical = normalizePhoneCanonicalKey(digits, null);
    const alreadyListed = filteredContacts.some(c => c.key === canonical);
    if (alreadyListed) return null;
    const normalizedDigits = (digits.length === 10 || digits.length === 11) ? `55${digits}` : digits;
    return {
      key: `direct:${normalizedDigits}`,
      id: `direct_${normalizedDigits}`,
      name: formatForwardPhoneDisplay(normalizedDigits, null),
      phone: normalizedDigits,
      whatsapp_jid: `${normalizedDigits}@s.whatsapp.net`,
      isGroup: false,
      isSameInbox: false,
      isDirectNumber: true,
      tags: []
    };
  }, [search, filteredContacts]);

  const selectedContactsMap = useMemo(() => {
    const byKey = new Map<string, any>();
    for (const c of unifiedContacts) byKey.set(c.key, c);
    if (directTypedPhoneTarget) byKey.set(directTypedPhoneTarget.key, directTypedPhoneTarget);
    return byKey;
  }, [unifiedContacts, directTypedPhoneTarget]);

  if (!isOpen) return null;

  const toggleSelect = (key: string) => {
    if (isSending) return;
    setErrorMsg(null);
    setSelectedKeys(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);
  };

  const executeForward = async (targetsToProcess: any[]) => {
    if (targetsToProcess.length === 0 || isSending) return;
    setIsSending(true);
    setErrorMsg(null);
    try {
      const payload = targetsToProcess.map(t => ({
        ...t,
        targetInstanceId: selectedInstanceId
      }));
      await onForward(payload.length === 1 ? payload[0] : payload);
      onClose();
    } catch (e: any) {
      console.error('[ForwardMessageModal] Erro ao encaminhar:', e);
      setErrorMsg(e?.message || 'Não foi possível encaminhar a mensagem. Verifique a conexão da caixa.');
    } finally {
      setIsSending(false);
    }
  };

  const recentSlice = !search.trim() && filterScope === 'all' ? filteredContacts.slice(0, 8) : [];
  const mainSlice = !search.trim() && filterScope === 'all' ? filteredContacts.slice(8) : filteredContacts;

  const cleanPreviewText = String(message?.text || messagePreview || '')
    .replace(/[_*~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const mediaBadgeLabel =
    message?.mediaType === 'image' ? '📷 Imagem' :
    message?.mediaType === 'video' ? '🎥 Vídeo' :
    message?.mediaType === 'audio' ? '🎵 Áudio' :
    message?.mediaType === 'document' ? '📄 Documento' : null;

  const renderContactRow = (c: any) => {
    const isSelected = selectedKeys.includes(c.key);
    const formattedPhone = formatForwardPhoneDisplay(c.phone, c.whatsapp_jid);

    return (
      <div
        key={c.key}
        onClick={() => toggleSelect(c.key)}
        className={cn(
          'group flex items-center gap-3 px-3 py-2.5 rounded-2xl cursor-pointer transition-all border',
          isSending && 'opacity-50 pointer-events-none',
          isSelected
            ? 'bg-[#00a884]/15 border-[#00a884]/40'
            : 'border-transparent hover:bg-[#f0f2f5] dark:hover:bg-white/[0.04]'
        )}
      >
        {/* Checkbox visual */}
        <div className={cn(
          'w-5 h-5 rounded-md flex items-center justify-center border transition-all shrink-0',
          isSelected
            ? 'bg-[#00a884] border-[#00a884] text-white shadow-sm'
            : 'border-gray-300 dark:border-white/20 group-hover:border-[#00a884]/60'
        )}>
          {isSelected && <Check size={13} strokeWidth={3} />}
        </div>

        <ForwardContactAvatar name={c.name} avatar={c.avatar} isGroup={c.isGroup} />

        <div className="flex flex-col flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold text-sm text-[#111b21] dark:text-[#e9edef] truncate">
              {c.name}
            </span>
            {c.isSameInbox && (
              <span className="px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25 shrink-0">
                Nesta caixa
              </span>
            )}
            {c.isDirectNumber && (
              <span className="px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide rounded-md bg-sky-500/15 text-sky-400 border border-sky-500/25 shrink-0">
                Novo número
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-[#54656f] dark:text-[#8696a0] truncate mt-0.5">
            {formattedPhone && <span>{formattedPhone}</span>}
            {Array.isArray(c.tags) && c.tags.length > 0 && (
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-black/5 dark:bg-white/5 text-[#54656f] dark:text-[#aebac1] truncate max-w-[120px]">
                {c.tags[0]}
              </span>
            )}
          </div>
        </div>

        {/* Envio rápido em 1 clique caso nenhum outro esteja marcado */}
        {selectedKeys.length === 0 && (
          <button
            type="button"
            disabled={isSending}
            onClick={(e) => {
              e.stopPropagation();
              executeForward([c]);
            }}
            className="px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-[#00a884]/15 hover:bg-[#00a884] text-[#00a884] hover:text-white opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all shrink-0"
            title="Encaminhar imediatamente para este contato"
          >
            Enviar
          </button>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in duration-200"
      onClick={() => !isSending && onClose()}
    >
      <div
        onClick={e => e.stopPropagation()}
        className="relative bg-white dark:bg-[#111b21] border border-black/5 dark:border-white/10 rounded-[28px] shadow-2xl w-full max-w-lg flex flex-col max-h-[88vh] animate-in zoom-in-95 duration-200 overflow-hidden"
      >
        {/* Header + Preview rico da mensagem + Seletor da Caixa de Envio */}
        <div className="p-4 sm:p-5 bg-[#f0f2f5] dark:bg-[#202c33] border-b border-black/5 dark:border-white/5 shrink-0 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {message?.mediaType === 'image' && message?.mediaUrl && (
                <img
                  src={message.mediaUrl}
                  alt="Preview"
                  className="w-11 h-11 rounded-xl object-cover border border-white/10 shrink-0 bg-black/20"
                />
              )}
              <div className="flex flex-col min-w-0">
                <h2 className="text-lg font-bold text-[#111b21] dark:text-[#e9edef] leading-tight">
                  Encaminhar Mensagem
                </h2>
                <div className="flex items-center gap-1.5 mt-1 min-w-0">
                  {mediaBadgeLabel && (
                    <span className="px-2 py-0.5 text-[11px] font-semibold rounded-md bg-[#00a884]/15 text-[#00a884] shrink-0">
                      {mediaBadgeLabel}
                    </span>
                  )}
                  {cleanPreviewText && (
                    <span className="text-xs text-[#54656f] dark:text-[#8696a0] truncate">
                      {cleanPreviewText}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <button
              onClick={onClose}
              disabled={isSending}
              className="p-2 text-[#54656f] dark:text-[#8696a0] hover:text-[#111b21] dark:hover:text-[#e9edef] bg-black/5 dark:bg-white/5 rounded-full transition-colors shrink-0"
            >
              <X size={18} />
            </button>
          </div>

          {/* Seletor transparente de qual Caixa de WhatsApp fará o disparo */}
          {availableInstances.length > 0 && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/70 dark:bg-[#111b21]/70 border border-black/5 dark:border-white/5 text-xs">
              <span className="text-[#54656f] dark:text-[#8696a0] font-medium shrink-0">
                Enviar pela caixa:
              </span>
              <select
                value={selectedInstanceId}
                onChange={e => setSelectedInstanceId(e.target.value)}
                disabled={isSending}
                className="bg-transparent font-bold text-[#00a884] outline-none cursor-pointer text-right truncate max-w-[240px]"
              >
                {availableInstances.map((inst: any) => (
                  <option key={inst.id} value={inst.id} className="bg-[#111b21] text-[#e9edef]">
                    🟢 {inst.display_name || inst.whatsapp_name || inst.phone_number || inst.id}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Barra de Pesquisa + Pílulas de Filtro Inteligente */}
        <div className="px-4 sm:px-5 pt-3.5 pb-3 bg-white dark:bg-[#111b21] shrink-0 border-b border-black/5 dark:border-white/5 space-y-2.5">
          <div className="relative">
            <Search size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="Buscar por nome, telefone, etiqueta ou digitar número..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              autoFocus
              className="w-full pl-10 pr-9 py-2.5 bg-[#f0f2f5] dark:bg-[#202c33] border border-transparent focus:border-[#00a884]/60 focus:bg-white dark:focus:bg-[#2a3942] rounded-xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all text-sm"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white p-0.5"
              >
                <X size={15} />
              </button>
            ) : isSearchingDb ? (
              <Loader2 size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-[#00a884] animate-spin" />
            ) : null}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {[
              { id: 'all', label: `Todos (${unifiedContacts.length})` },
              { id: 'same_inbox', label: 'Desta Caixa' },
              { id: 'contacts', label: 'Contatos' },
              { id: 'groups', label: 'Grupos' }
            ].map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterScope(tab.id as any)}
                className={cn(
                  'px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-all border',
                  filterScope === tab.id
                    ? 'bg-[#00a884] text-white border-[#00a884] shadow-sm'
                    : 'bg-[#f0f2f5] dark:bg-[#202c33] text-[#54656f] dark:text-[#8696a0] border-transparent hover:text-[#111b21] dark:hover:text-[#e9edef]'
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Chips dos destinatários selecionados */}
          {selectedKeys.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap pt-1 max-h-20 overflow-y-auto custom-scrollbar">
              {selectedKeys.map(k => {
                const item = selectedContactsMap.get(k);
                if (!item) return null;
                return (
                  <span
                    key={k}
                    onClick={() => toggleSelect(k)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-[#00a884]/15 text-[#00a884] border border-[#00a884]/30 cursor-pointer hover:bg-[#00a884]/25"
                  >
                    <span className="truncate max-w-[140px]">{item.name}</span>
                    <X size={12} />
                  </span>
                );
              })}
            </div>
          )}
        </div>

        {/* Alerta de erro visível caso ocorra falha */}
        {errorMsg && (
          <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle size={15} className="shrink-0 text-rose-400" />
            <span className="flex-1">{errorMsg}</span>
          </div>
        )}

        {/* Lista de Contatos Deduplicada */}
        <div className="flex-1 overflow-y-auto px-3 sm:px-4 py-2 custom-scrollbar">
          {directTypedPhoneTarget && (
            <div className="mb-3">
              <h3 className="px-2 py-1.5 text-[11px] font-bold uppercase tracking-wider text-sky-400">
                Enviar para Número Digitado
              </h3>
              {renderContactRow(directTypedPhoneTarget)}
            </div>
          )}

          {recentSlice.length > 0 && (
            <div className="mb-3">
              <h3 className="px-2 py-1.5 text-[11px] font-bold uppercase tracking-wider text-[#00a884]">
                Recentes
              </h3>
              <div className="flex flex-col gap-0.5">
                {recentSlice.map(renderContactRow)}
              </div>
            </div>
          )}

          {mainSlice.length > 0 && (
            <div className="pb-3">
              <h3 className="px-2 py-1.5 text-[11px] font-bold uppercase tracking-wider text-[#00a884]">
                {search.trim()
                  ? `Resultados Únicos (${filteredContacts.length})`
                  : recentSlice.length > 0
                    ? 'Todos os Contatos'
                    : `Contatos (${filteredContacts.length})`}
              </h3>
              <div className="flex flex-col gap-0.5">
                {mainSlice.map(renderContactRow)}
              </div>
            </div>
          )}

          {filteredContacts.length === 0 && !directTypedPhoneTarget && (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <div className="w-14 h-14 bg-[#f0f2f5] dark:bg-[#202c33] flex items-center justify-center rounded-full mb-3">
                {isSearchingDb ? (
                  <Loader2 size={24} className="text-[#00a884] animate-spin" />
                ) : (
                  <Search size={24} className="text-[#54656f] dark:text-[#8696a0]" />
                )}
              </div>
              <span className="text-[#111b21] dark:text-[#e9edef] font-semibold text-base">
                {isSearchingDb ? 'Buscando contatos na base...' : 'Nenhum contato encontrado'}
              </span>
              <span className="text-xs text-[#54656f] dark:text-[#8696a0] mt-1 max-w-[260px]">
                Pesquise por nome, telefone ou digite o DDD + número completo para encaminhar direto.
              </span>
            </div>
          )}
        </div>

        {/* Barra Inferior de Confirmação (Multi-Seleção ou Seleção Única) */}
        <div className="p-4 bg-[#f0f2f5] dark:bg-[#202c33] border-t border-black/5 dark:border-white/5 flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-[#54656f] dark:text-[#8696a0]">
            {selectedKeys.length > 0
              ? `${selectedKeys.length} destinatário(s) selecionado(s)`
              : 'Selecione 1 ou mais contatos (ou clique em Enviar)'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSending}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold text-[#54656f] dark:text-[#8696a0] hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={selectedKeys.length === 0 || isSending}
              onClick={() => {
                const chosen = selectedKeys.map(k => selectedContactsMap.get(k)).filter(Boolean);
                executeForward(chosen);
              }}
              className={cn(
                'px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all shadow-md',
                selectedKeys.length > 0 && !isSending
                  ? 'bg-[#00a884] hover:bg-[#009675] text-white cursor-pointer'
                  : 'bg-gray-300 dark:bg-white/10 text-gray-500 dark:text-white/30 cursor-not-allowed shadow-none'
              )}
            >
              {isSending ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  <span>Encaminhando...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={15} />
                  <span>Encaminhar{selectedKeys.length > 0 ? ` (${selectedKeys.length})` : ''}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// -- Snooze (Adiar) Modal
export interface SnoozeModalProps extends BaseModalProps {
  contactId: string;
}

export function SnoozeModal({ isOpen, onClose, contactId }: SnoozeModalProps) {
  const updateConversationField = useChatStore(state => state.updateConversationField);
  const agents = useChatStore(state => state.agents);
  const [isSaving, setIsSaving] = useState(false);

  if (!isOpen) return null;

  const handleSnooze = async (type: '1h' | '2h' | '4h' | 'tomorrow' | 'next_week' | '15d' | '30d' | '60d') => {
    setIsSaving(true);
    try {
      const targetDate = new Date();
      
      switch (type) {
        case '1h':
          targetDate.setHours(targetDate.getHours() + 1);
          break;
        case '2h':
          targetDate.setHours(targetDate.getHours() + 2);
          break;
        case '4h':
          targetDate.setHours(targetDate.getHours() + 4);
          break;
        case 'tomorrow':
          targetDate.setDate(targetDate.getDate() + 1);
          targetDate.setHours(8, 30, 0, 0);
          break;
        case 'next_week': {
          const currentDay = targetDate.getDay();
          const daysToNextMonday = currentDay === 0 ? 1 : 8 - currentDay;
          targetDate.setDate(targetDate.getDate() + daysToNextMonday);
          targetDate.setHours(8, 30, 0, 0);
          break;
        }
        case '15d':
          targetDate.setDate(targetDate.getDate() + 15);
          targetDate.setHours(8, 30, 0, 0);
          break;
        case '30d':
          targetDate.setDate(targetDate.getDate() + 30);
          targetDate.setHours(8, 30, 0, 0);
          break;
        case '60d':
          targetDate.setDate(targetDate.getDate() + 60);
          targetDate.setHours(8, 30, 0, 0);
          break;
      }

      const currentUserEmail = typeof window !== 'undefined' ? (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')) : null;
      const me = agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail?.toLowerCase());

      await updateConversationField(contactId, { 
        status: 'snoozed', 
        snoozed_until: targetDate.toISOString(),
        snoozed_at: new Date().toISOString(),
        snoozed_by: me?.id || null
      });

      // Se a conversa adiada era o chat atualmente ativo, alterna para o próximo atendimento aberto ou limpa a tela
      const currentActiveId = useChatStore.getState().activeChatId;
      if (currentActiveId === contactId || (currentActiveId && currentActiveId.startsWith(contactId + '_'))) {
        const remaining = useChatStore.getState().contacts.filter(c => 
          c.id !== contactId && 
          c.conv_id !== contactId &&
          !(c.conv_status === 'snoozed' && c.snoozed_until && new Date(c.snoozed_until).getTime() > Date.now()) && 
          c.conv_status !== 'resolved' && 
          c.conv_status !== 'closed' && 
          !c.is_blocked
        );
        if (remaining.length > 0) {
          useChatStore.setState({ activeChatId: remaining[0].id });
        } else {
          useChatStore.setState({ activeChatId: null });
        }
      }

      onClose();
    } catch (error) {
      console.error(error);
      alert('Erro ao agendar conversa.');
    } finally {
      setIsSaving(false);
    }
  };

  const options = [
    { label: '1 Hora', icon: <Clock size={16} />, onClick: () => handleSnooze('1h') },
    { label: '2 Horas', icon: <Clock size={16} />, onClick: () => handleSnooze('2h') },
    { label: '4 Horas', icon: <Clock size={16} />, onClick: () => handleSnooze('4h') },
    { label: 'Amanhã', icon: <CalendarDays size={16} />, onClick: () => handleSnooze('tomorrow') },
    { label: 'Próx. Semana', icon: <CalendarDays size={16} />, onClick: () => handleSnooze('next_week') },
    { label: '15 Dias', icon: <CalendarDays size={16} />, onClick: () => handleSnooze('15d') },
    { label: '30 Dias', icon: <CalendarDays size={16} />, onClick: () => handleSnooze('30d') },
    { label: '60 Dias', icon: <CalendarDays size={16} />, onClick: () => handleSnooze('60d') },
  ];

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[200] flex items-center justify-center p-4 animate-in fade-in duration-200" onClick={onClose}>
      <div className="bg-white dark:bg-[#111b21] rounded-2xl w-full max-w-[400px] shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200 border border-black/5 dark:border-white/5 flex flex-col" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-black/5 dark:border-white/5 bg-[#f0f2f5] dark:bg-[#202c33]">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-amber-500/10 flex items-center justify-center text-amber-500">
              <Clock size={18} />
            </div>
            <h2 className="text-base font-semibold text-[#111b21] dark:text-[#e9edef]">Adiar Conversa</h2>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded-full text-[#54656f] dark:text-[#8696a0] transition-colors">
            <X size={20} />
          </button>
        </div>

        {/* Content */}
        <div className="p-6">
          <p className="text-[13px] text-[#54656f] dark:text-[#8696a0] mb-5 text-center px-4">
            Escolha quando o atendimento deve retornar à lista principal. A conversa será reaberta e você será notificado.
          </p>
          <div className="grid grid-cols-2 gap-3">
             {options.map((opt, i) => (
                <button
                  key={i}
                  onClick={opt.onClick}
                  disabled={isSaving}
                  className="flex items-center justify-center gap-2 py-3 px-4 rounded-[14px] border border-black/5 dark:border-white/5 bg-[#f0f2f5] dark:bg-[#202c33] hover:bg-amber-500/10 hover:border-amber-500/30 hover:text-amber-500 text-[#111b21] dark:text-[#e9edef] font-medium transition-all text-[13px] disabled:opacity-50"
                >
                  <span className="opacity-70 group-hover:opacity-100">{opt.icon}</span>
                  {opt.label}
                </button>
             ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function SnoozedListModal({ isOpen, onClose }: SnoozedListModalProps) {
  const contacts = useChatStore(state => state.contacts);
  const agents = useChatStore(state => state.agents);
  const updateConversationField = useChatStore(state => state.updateConversationField);

  const [searchTerm, setSearchTerm] = useState('');
  const [isProcessingId, setIsProcessingId] = useState<string | null>(null);

  if (!isOpen) return null;

  // Filtrar contatos adiados (snoozed) do store local
  const snoozedList = contacts.filter(c => c.conv_status === 'snoozed');

  const handleReopen = async (contactId: string) => {
    setIsProcessingId(contactId);
    try {
      await updateConversationField(contactId, { 
        status: 'open', 
        snoozed_until: null,
        snoozed_at: null,
        snoozed_by: null
      });
    } catch (e) {
      console.error(e);
      alert('Erro ao reabrir conversa.');
    } finally {
      setIsProcessingId(null);
    }
  };

  const getAgentName = (agentId: string | null | undefined) => {
    if (!agentId) return 'Sistema / Desconhecido';
    const agent = agents.find(a => a.id === agentId);
    return agent ? agent.full_name || agent.email : 'Agente Removido';
  };

  const formatDate = (dateStr: string | null | undefined) => {
    if (!dateStr) return '-';
    const d = new Date(dateStr);
    return d.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const getRemainingTimeText = (dateStr: string) => {
    const diff = new Date(dateStr).getTime() - Date.now();
    if (diff <= 0) return 'Reabrendo...';
    
    const minutes = Math.floor(diff / 60000);
    if (minutes < 60) return `Reabre em ${minutes}m`;
    
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `Reabre em ${hours}h ${minutes % 60}m`;
    
    const days = Math.floor(hours / 24);
    return `Reabre em ${days}d ${hours % 24}h`;
  };

  // Filtrar conversas que combinam com o termo de busca
  const filteredSnoozed = snoozedList.filter(c => {
    const name = (c.custom_name || c.name || c.push_name || c.phone || '').toLowerCase();
    return name.includes(searchTerm.toLowerCase());
  });

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 animate-in fade-in duration-200" onClick={onClose}>
      <div className="absolute inset-0 bg-black/60 dark:bg-black/85 backdrop-blur-sm transition-opacity" />
      
      <div 
        className="relative w-full max-w-2xl bg-white/95 dark:bg-[#111b21]/95 backdrop-blur-xl border border-black/5 dark:border-white/10 rounded-[32px] shadow-2xl p-6 flex flex-col max-h-[85vh] animate-in zoom-in-95 slide-in-from-bottom-4 duration-300"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-black/5 dark:border-white/5 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/10 flex items-center justify-center text-amber-500 shadow-inner">
              <CalendarClock size={24} className="animate-pulse" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-[#111b21] dark:text-[#e9edef] leading-tight">
                Conversas Adiadas
              </h2>
              <p className="text-xs text-gray-500 dark:text-[#8696a0] mt-0.5">
                Total de {filteredSnoozed.length} {filteredSnoozed.length === 1 ? 'conversa aguardando' : 'conversas aguardando'} reabertura automática.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-2.5 rounded-full bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 text-gray-500 transition-colors">
            <X size={20} />
          </button>
        </div>

        {/* Busca */}
        <div className="my-4 relative shrink-0">
          <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
          <input 
            type="text" 
            placeholder="Pesquisar por contato..." 
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className="w-full pl-11 pr-4 py-3 bg-[#f0f2f5] dark:bg-[#202c33] border border-transparent focus:border-amber-500/30 focus:bg-white dark:focus:bg-[#2a3942] rounded-2xl outline-none text-[#111b21] dark:text-[#e9edef] transition-all text-sm shadow-inner"
          />
        </div>

        {/* Lista */}
        <div className="flex-1 overflow-y-auto pr-1 custom-scrollbar">
          {filteredSnoozed.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center animate-in fade-in duration-300">
              <div className="w-20 h-20 bg-amber-500/5 rounded-full flex items-center justify-center mb-4">
                <Clock size={36} className="text-amber-500/50" />
              </div>
              <h3 className="text-base font-bold text-[#111b21] dark:text-white">Nenhuma conversa adiada</h3>
              <p className="text-xs text-[#54656f] dark:text-[#8696a0] mt-1 max-w-[280px]">
                {searchTerm ? 'Nenhum resultado corresponde à sua pesquisa.' : 'Todos os seus contatos estão ativos ou foram atendidos!'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredSnoozed.map(item => {
                const displayName = item.custom_name || item.name || item.push_name || item.phone;
                const avatarFallback = `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=random&color=fff`;

                return (
                  <div 
                    key={item.id}
                    className="p-4 rounded-3xl border border-black/5 dark:border-white/5 bg-[#f0f2f5]/50 dark:bg-black/25 flex flex-col md:flex-row md:items-center justify-between gap-4 transition-all hover:bg-[#f0f2f5]/80 dark:hover:bg-black/40 group relative overflow-hidden"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <img 
                        src={item.profile_picture_url || avatarFallback} 
                        alt={displayName} 
                        className="w-12 h-12 rounded-full object-cover shadow-sm bg-gray-200 dark:bg-gray-800 ring-2 ring-transparent group-hover:ring-amber-500/20 transition-all shrink-0" 
                        onError={(e) => {
                          e.currentTarget.src = avatarFallback;
                        }}
                      />
                      <div className="flex flex-col min-w-0">
                        <span className="font-bold text-[#111b21] dark:text-[#e9edef] truncate text-[14px]">
                          {displayName}
                        </span>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-[11px] text-[#54656f] dark:text-[#8696a0]">
                          <span className="flex items-center gap-1">
                            <User size={12} className="text-violet-500" />
                            <span>Adiado por: <strong className="text-gray-700 dark:text-gray-300">{getAgentName(item.snoozed_by)}</strong></span>
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Informações de datas com visual premium */}
                    <div className="flex flex-wrap items-center gap-4 text-[11px]">
                      <div className="flex flex-col gap-0.5 bg-white/40 dark:bg-[#182229]/50 border border-black/5 dark:border-white/5 rounded-2xl p-2 min-w-[125px]">
                        <span className="text-[9px] uppercase font-bold tracking-wider text-gray-400">Adiado em</span>
                        <span className="font-semibold text-gray-700 dark:text-[#d1d7db]">{formatDate(item.snoozed_at)}</span>
                      </div>

                      <div className="flex flex-col gap-0.5 bg-amber-500/5 dark:bg-amber-500/10 border border-amber-500/10 rounded-2xl p-2 min-w-[125px]">
                        <span className="text-[9px] uppercase font-bold tracking-wider text-amber-500">Reabertura</span>
                        <span className="font-semibold text-amber-600 dark:text-amber-400">{formatDate(item.snoozed_until)}</span>
                      </div>

                      {/* Badge de tempo restante */}
                      {item.snoozed_until && (
                        <div className="px-2.5 py-1 bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-400 font-bold rounded-full text-[10px] shrink-0">
                          {getRemainingTimeText(item.snoozed_until)}
                        </div>
                      )}
                    </div>

                    <button
                      onClick={() => handleReopen(item.id)}
                      disabled={isProcessingId === item.id}
                      className="self-end md:self-center px-4 py-2.5 bg-gradient-to-tr from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 disabled:opacity-50 text-white rounded-2xl text-[12px] font-bold shadow-md shadow-violet-500/20 transition-all flex items-center justify-center gap-2 group/btn shrink-0"
                    >
                      {isProcessingId === item.id ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <>
                          <RefreshCw size={13} className="group-hover/btn:rotate-180 transition-transform duration-500 text-violet-200" />
                          <span>Reabrir</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export interface AssociatedCompaniesModalProps {
  isOpen: boolean;
  onClose: () => void;
  companies: any[];
}

export function AssociatedCompaniesModal({ isOpen, onClose, companies }: AssociatedCompaniesModalProps) {
  const [copiedDoc, setCopiedDoc] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleCopy = (doc: string) => {
    navigator.clipboard.writeText(doc);
    setCopiedDoc(doc);
    setTimeout(() => setCopiedDoc(null), 2000);
  };

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm transition-opacity" onClick={onClose} />
      
      <div className="relative w-full max-w-md bg-white dark:bg-[#111b21] rounded-[24px] shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        <div className="flex items-center justify-between p-4 border-b border-black/5 dark:border-white/5 bg-[#f0f2f5] dark:bg-[#202c33]">
          <h2 className="text-lg font-medium text-[#111b21] dark:text-[#e9edef] flex items-center gap-2">
            <Building2 className="w-5 h-5 text-indigo-500" />
            Empresas Associadas
          </h2>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/5 text-[#54656f] dark:text-[#aebac1] transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 max-h-[60vh] overflow-y-auto custom-scrollbar">
          {!companies || companies.length === 0 ? (
            <div className="text-center py-8 text-[#54656f] dark:text-[#8696a0]">
              <Building className="w-12 h-12 mx-auto mb-3 opacity-20" />
              <p>Nenhuma empresa associada a este contato.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {companies.map((company, index) => (
                <div key={company?.id || index} className="p-4 rounded-xl border border-black/5 dark:border-white/5 bg-[#f0f2f5] dark:bg-[#202c33] flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#111b21] dark:text-[#e9edef] text-sm">
                      {company?.name || 'Empresa desconhecida'}
                    </span>
                    {company?.document_number && (
                      <button
                        onClick={() => handleCopy(company.document_number)}
                        className="flex items-center gap-1.5 text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors"
                      >
                        {copiedDoc === company.document_number ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            <span>Copiado!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>{company.document_number}</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export interface CompanyDetailsModalProps extends BaseModalProps {
  contact: any;
  parentContact?: any;
  onUpdateCompany?: (updatedCompany: any) => void;
  onClearAssociation?: () => void;
}

export function CompanyDetailsModal({ isOpen, onClose, contact, parentContact, onUpdateCompany, onClearAssociation }: CompanyDetailsModalProps) {
  const [copiedDoc, setCopiedDoc] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState(false);
  
  const [editingCnpj, setEditingCnpj] = useState(false);
  const [cnpjInput, setCnpjInput] = useState('');
  const [savingCnpj, setSavingCnpj] = useState(false);

  const [selectedCompanyId, setSelectedCompanyId] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [allAvailableCompanies, setAllAvailableCompanies] = useState<any[]>([]);

  // Ticket Management States
  const activeTicket = useChatStore(s => s.activeTicket);
  const contactTickets = useChatStore(s => s.contactTickets);
  const updateActiveTicketDescription = useChatStore(s => s.updateActiveTicketDescription);
  const openTicketForContact = useChatStore(s => s.openTicketForContact);
  
  const [activeTicketDesc, setActiveTicketDesc] = useState('');
  const [isSavingDesc, setIsSavingDesc] = useState(false);
  const [showPastTickets, setShowPastTickets] = useState(false);
  const [instanceTicketMode, setInstanceTicketMode] = useState(false);

  useEffect(() => {
    if (!contact) {
      setInstanceTicketMode(false);
      return;
    }
    const instId = contact.instance_id || useChatStore.getState().tenantInfo?.evolution_api_instance;
    if (!instId) {
      setInstanceTicketMode(false);
      return;
    }

    import('../services/supabase').then(({ supabase }) => {
      supabase
        .from('whatsapp_instances')
        .select('ticket_mode')
        .eq('id', instId)
        .maybeSingle()
        .then(({ data }) => {
          setInstanceTicketMode(!!data?.ticket_mode);
        })
        .catch(() => {
          setInstanceTicketMode(false);
        });
    }).catch(() => {
      setInstanceTicketMode(false);
    });
  }, [contact, isOpen]);

  useEffect(() => {
    if (activeTicket) {
      setActiveTicketDesc(activeTicket.problem_description || '');
    } else {
      setActiveTicketDesc('');
    }
  }, [activeTicket]);

  const pastTickets = React.useMemo(() => {
    return contactTickets.filter(t => t.status === 'resolved');
  }, [contactTickets]);

  const activeTicketStats = React.useMemo(() => {
    if (!activeTicket || !contact?.messages) return { total_messages: 0, total_human_messages: 0, operators: [] };
    
    const start = new Date(activeTicket.opened_at);
    
    const ticketMsgs = contact.messages.filter(m => {
      const ts = new Date(m.timestamp || m.created_at);
      return ts >= start;
    });

    const humanMessages = ticketMsgs.filter(m => m.sender === 'human' || m.sender_type === 'human');
    const stats: Record<string, number> = {};
    let totalHuman = 0;

    humanMessages.forEach(m => {
      const text = m.text || m.text_content || '';
      const match = text.match(/^\*([^*:]+):\*/);
      if (match) {
        const name = match[1].trim();
        stats[name] = (stats[name] || 0) + 1;
        totalHuman++;
      } else {
        const fallbackName = m.payload?.agent_name || m.created_by_name || 'Agente';
        stats[fallbackName] = (stats[fallbackName] || 0) + 1;
        totalHuman++;
      }
    });

    const operators = Object.entries(stats).map(([name, count]) => ({
      name,
      count,
      percentage: totalHuman > 0 ? Math.round((count / totalHuman) * 100) : 0
    })).sort((a, b) => b.count - a.count);

    return {
      total_messages: ticketMsgs.length,
      total_human_messages: totalHuman,
      operators
    };
  }, [activeTicket, contact?.messages]);

  const companySelectRef = useRef<HTMLDivElement>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [searchCompanyQuery, setSearchCompanyQuery] = useState('');

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (companySelectRef.current && !companySelectRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (contact) {
      setCnpjInput(contact.document_number || '');
      setSelectedCompanyId('');
      setSelectedGroupId('');
      setSearchCompanyQuery('');
      setEditingCnpj(false);
    }
  }, [contact, isOpen]);

  const handleSaveAssociation = async () => {
    setSavingCnpj(true);
    try {
      const { supabase } = await import('../services/supabase');
      const realContactId = contact.id.includes('_') ? contact.id.split('_')[0] : contact.id;
      
      const newCompanyIds = [...(contact.company_ids || [])];
      if (selectedCompanyId && !newCompanyIds.includes(selectedCompanyId)) {
        newCompanyIds.push(selectedCompanyId);
      }
      
      const newTags = [...(contact.tags || [])];
      if (selectedGroupId && !newTags.includes(selectedGroupId)) {
        newTags.push(selectedGroupId);
      }
      
      const updatePayload: any = {};
      if (selectedCompanyId) {
        updatePayload.company_ids = newCompanyIds;
      }
      if (selectedGroupId) {
        updatePayload.tags = newTags;
      }
      
      if (Object.keys(updatePayload).length === 0) {
        setEditingCnpj(false);
        return;
      }
      
      const { error } = await supabase
        .from('contacts')
        .update(updatePayload)
        .eq('id', realContactId);

      if (error) throw error;

      await useChatStore.getState().logOperation(
        'UPDATE',
        'contacts',
        realContactId,
        { company_ids: contact.company_ids, tags: contact.tags },
        updatePayload
      );

      // Update locally in useChatStore
      const currentContacts = useChatStore.getState().contacts;
      const updatedContacts = currentContacts.map((c: any) => {
        if (c.id === contact.id) {
          return { ...c, ...updatePayload };
        }
        return c;
      });
      useChatStore.setState({ contacts: updatedContacts });

      // Update in active chat if matching
      const activeChat = useChatStore.getState().activeChat;
      if (activeChat && activeChat.id === contact.id) {
        useChatStore.getState().setActiveChat({ ...activeChat, ...updatePayload });
      }

      // Update references
      if (updatePayload.company_ids) contact.company_ids = updatePayload.company_ids;
      if (updatePayload.tags) contact.tags = updatePayload.tags;

      if (onUpdateCompany) {
        onUpdateCompany({ id: contact.id, ...updatePayload });
      }

      setEditingCnpj(false);
      setSelectedCompanyId('');
      setSelectedGroupId('');
    } catch (err: any) {
      console.error('[Save Association] Error:', err);
      alert('Erro ao salvar associação: ' + (err.message || String(err)));
    } finally {
      setSavingCnpj(false);
    }
  };

  const handleRemoveCompanyAssociation = async (companyId: string) => {
    if (!confirm('Deseja realmente desvincular esta empresa?')) return;
    try {
      const { supabase } = await import('../services/supabase');
      const realContactId = contact.id.includes('_') ? contact.id.split('_')[0] : contact.id;
      
      const newCompanyIds = (contact.company_ids || []).filter((id: string) => id !== companyId);
      
      const { error } = await supabase
        .from('contacts')
        .update({ company_ids: newCompanyIds })
        .eq('id', realContactId);

      if (error) throw error;

      const currentContacts = useChatStore.getState().contacts;
      const updatedContacts = currentContacts.map((c: any) => {
        if (c.id === contact.id) {
          return { ...c, company_ids: newCompanyIds };
        }
        return c;
      });
      useChatStore.setState({ contacts: updatedContacts });

      contact.company_ids = newCompanyIds;
      
      const activeChat = useChatStore.getState().activeChat;
      if (activeChat && activeChat.id === contact.id) {
        useChatStore.getState().setActiveChat({ ...activeChat, company_ids: newCompanyIds });
      }

      if (onUpdateCompany) {
        onUpdateCompany({ id: contact.id, company_ids: newCompanyIds });
      }
    } catch (err: any) {
      alert('Erro ao remover empresa: ' + (err.message || String(err)));
    }
  };

  const handleRemoveGroupAssociation = async (groupId: string) => {
    if (!confirm('Deseja realmente remover este contato do grupo?')) return;
    try {
      const { supabase } = await import('../services/supabase');
      const realContactId = contact.id.includes('_') ? contact.id.split('_')[0] : contact.id;
      
      const newTags = (contact.tags || []).filter((t: string) => t !== groupId);
      
      const { error } = await supabase
        .from('contacts')
        .update({ tags: newTags })
        .eq('id', realContactId);

      if (error) throw error;

      const currentContacts = useChatStore.getState().contacts;
      const updatedContacts = currentContacts.map((c: any) => {
        if (c.id === contact.id) {
          return { ...c, tags: newTags };
        }
        return c;
      });
      useChatStore.setState({ contacts: updatedContacts });

      contact.tags = newTags;

      const activeChat = useChatStore.getState().activeChat;
      if (activeChat && activeChat.id === contact.id) {
        useChatStore.getState().setActiveChat({ ...activeChat, tags: newTags });
      }

      if (onUpdateCompany) {
        onUpdateCompany({ id: contact.id, tags: newTags });
      }
    } catch (err: any) {
      alert('Erro ao remover grupo: ' + (err.message || String(err)));
    }
  };
  
  const allContacts = useChatStore(s => s.contacts);
  const tenantInfo = useChatStore(s => s.tenantInfo);
  const contactGroups = tenantInfo?.settings?.contactGroups;

  const hasGroupSync = (() => {
    if (!contact) return false;
    const groupIds = new Set((contactGroups || []).map((g: any) => g.id));
    if (Array.isArray(contact.tags) && contact.tags.some((t: string) => groupIds.has(t))) {
      return true;
    }
    const linkedCompanyIds = Array.isArray(contact.company_ids) ? contact.company_ids : [];
    if (linkedCompanyIds.length > 0) {
      const companies = allContacts.filter((c: any) => linkedCompanyIds.includes(c.id));
      if (companies.some((c: any) => Array.isArray(c.tags) && c.tags.some((t: string) => groupIds.has(t)))) {
         return true;
      }
    }
    return false;
  })();

  const [loadingGroups, setLoadingGroups] = useState(false);
  const [matchingGroups, setMatchingGroups] = useState<any[]>([]);
  const [groupCompanies, setGroupCompanies] = useState<any[]>([]);

  useEffect(() => {
    if (!isOpen || !contact) return;

    const fetchGroupData = async () => {
      setLoadingGroups(true);
      try {
        const { supabase } = await import('../services/supabase');
        const tenantId = tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
        
        // 1. Fetch explicit companies with document_type = 'cnpj' OR fantasy_name OR document_number
        const { data: explicitCompanies } = await supabase
          .from('contacts')
          .select('id, name, custom_name, fantasy_name, document_number, document_type, tags, company_ids')
          .eq('tenant_id', tenantId)
          .or('document_type.eq.cnpj,fantasy_name.neq.,document_number.neq.');

        // 2. Fetch all contacts that have company_ids defined to find referenced company IDs
        const { data: contactsWithCompanies } = await supabase
          .from('contacts')
          .select('company_ids')
          .eq('tenant_id', tenantId)
          .not('company_ids', 'is', null)
          .neq('company_ids', '{}');

        const referencedIds = new Set<string>();
        if (contactsWithCompanies) {
          contactsWithCompanies.forEach(c => {
            if (Array.isArray(c.company_ids)) {
              c.company_ids.forEach((id: string) => {
                if (id) referencedIds.add(id);
              });
            }
          });
        }

        let companiesData = explicitCompanies || [];
        if (referencedIds.size > 0) {
          const explicitIds = new Set(companiesData.map(c => c.id));
          const idsToFetch = Array.from(referencedIds).filter(id => !explicitIds.has(id));
          
          if (idsToFetch.length > 0) {
            const { data: linkedCompanies } = await supabase
              .from('contacts')
              .select('id, name, fantasy_name, document_number, tags, company_ids')
              .eq('tenant_id', tenantId)
              .in('id', idsToFetch);
              
            if (linkedCompanies) {
              companiesData = [...companiesData, ...linkedCompanies];
            }
          }
        }

        if (!companiesData) return;
        setAllAvailableCompanies(companiesData);

        const groupIds = new Set<string>();
        if (Array.isArray(contact.tags)) {
          contact.tags.forEach((t: string) => groupIds.add(t));
        }
        
        const rawContactDoc = contact.document_number ? contact.document_number.replace(/\D/g, '') : null;
        
        const linkedCompanies = companiesData.filter((c: any) => {
          const rawCompanyDoc = c.document_number ? c.document_number.replace(/\D/g, '') : null;
          return (
            (rawContactDoc && rawCompanyDoc && rawContactDoc === rawCompanyDoc) || 
            (Array.isArray(contact.company_ids) && contact.company_ids.includes(c.id))
          );
        });

        for (const c of linkedCompanies) {
          if (Array.isArray(c.tags)) {
            c.tags.forEach((t: string) => groupIds.add(t));
          }
        }

        const safeContactGroups = contactGroups || [];
        const mGroups = safeContactGroups.filter(g => groupIds.has(g.id));
        setMatchingGroups(mGroups);

        if (mGroups.length > 0) {
          const validGroupIds = new Set(mGroups.map(g => g.id));
          const gCompanies = companiesData.filter((c: any) => 
            Array.isArray(c.tags) && c.tags.some((t: string) => validGroupIds.has(t))
          );
          setGroupCompanies(Array.from(new Map(gCompanies.map((c: any) => [c.id, c])).values()));
        } else {
          setGroupCompanies([]);
        }

      } catch (err) {
        console.error(err);
      } finally {
        setLoadingGroups(false);
      }
    };

    fetchGroupData();
  }, [isOpen, contact, contactGroups]);

  if (!isOpen || !contact) return null;

  const rawCnpj = (() => {
    if (contact.document_number) return contact.document_number.replace(/\D/g, '');
    const firstCompany = (contact.company_ids || [])
      .map((id: string) => allAvailableCompanies.find(c => c.id === id))
      .find((c: any) => c && c.document_number);
    return firstCompany ? firstCompany.document_number.replace(/\D/g, '') : '';
  })();
  const billingUrl = rawCnpj ? `https://mensalidadedatadivas.vercel.app/?e=${rawCnpj}` : null;

  // Format phone number to (XX) XXXXX-XXXX for display
  const formatPhone = (p: string) => {
    let clean = p.replace(/\D/g, '');
    if (clean.startsWith('55') && clean.length >= 12) clean = clean.substring(2);
    if (clean.length === 11) return `(${clean.substring(0, 2)}) ${clean.substring(2, 7)}-${clean.substring(7)}`;
    if (clean.length === 10) return `(${clean.substring(0, 2)}) ${clean.substring(2, 6)}-${clean.substring(6)}`;
    return p;
  };

  // Format CNPJ or CPF
  const formatDocument = (doc: string) => {
    if (!doc) return '';
    const clean = doc.replace(/\D/g, '');
    if (clean.length === 14) {
      return clean.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
    }
    if (clean.length === 11) {
      return clean.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
    }
    return doc;
  };

  const handleCopyDoc = () => {
    if (contact.document_number) {
      navigator.clipboard.writeText(contact.document_number);
      setCopiedDoc(true);
      setTimeout(() => setCopiedDoc(false), 2000);
    }
  };

  const handleCopyPhone = () => {
    if (contact.phone) {
      navigator.clipboard.writeText(contact.phone);
      setCopiedPhone(true);
      setTimeout(() => setCopiedPhone(false), 2000);
    }
  };

  const handleSaveCnpj = async () => {
    if (!cnpjInput.trim()) return;
    setSavingCnpj(true);
    try {
      const { supabase } = await import('../services/supabase');
      const cleanDoc = cnpjInput.replace(/\D/g, '');
      const realContactId = contact.id.includes('_') ? contact.id.split('_')[0] : contact.id;
      const { error } = await supabase
        .from('contacts')
        .update({ document_number: cleanDoc })
        .eq('id', realContactId);

      if (error) throw error;

      await useChatStore.getState().logOperation(
        'UPDATE',
        'contacts',
        realContactId,
        { document_number: contact.document_number },
        { document_number: cleanDoc }
      );

      // Update locally in useChatStore (contacts list)
      const currentContacts = useChatStore.getState().contacts;
      const updatedContacts = currentContacts.map((c: any) => {
        if (c.id === contact.id) {
          return { ...c, document_number: cleanDoc };
        }
        return c;
      });
      useChatStore.setState({ contacts: updatedContacts });

      // Update the contact reference in-place
      contact.document_number = cleanDoc;

      if (onUpdateCompany) {
        onUpdateCompany({ id: contact.id, document_number: cleanDoc });
      }

      setEditingCnpj(false);
    } catch (err: any) {
      console.error('[Save CNPJ] Error:', err);
      alert('Erro ao salvar CNPJ: ' + (err.message || String(err)));
    } finally {
      setSavingCnpj(false);
    }
  };

  const companyColor = (() => {
    if (contact.document_type === 'cnpj') {
      const group = (contactGroups || []).find((g: any) => (contact.tags || []).includes(g.id));
      return group?.color || '#10b981'; // Default emerald for company
    } else {
      const linked = (contact.company_ids || [])
        .map((id: string) => allAvailableCompanies.find(c => c.id === id))
        .filter(Boolean);
      if (linked.length > 0) {
        const group = (contactGroups || []).find((g: any) => (linked[0].tags || []).includes(g.id));
        return group?.color || '#3b82f6'; // Associated company color
      }
      return '#6b7280'; // Default gray
    }
  })();

  const hasRightColumnContent = instanceTicketMode || (matchingGroups.length > 0 && groupCompanies.length > 0);

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/45 dark:bg-black/65 backdrop-blur-sm animate-in fade-in duration-300" onClick={onClose} />
      
      <div className={cn(
        "relative w-full bg-white/95 dark:bg-[#111b21]/95 backdrop-blur-xl border border-slate-200/40 dark:border-white/10 rounded-[32px] shadow-2xl p-6 flex flex-col max-h-[90vh] animate-in zoom-in-95 slide-in-from-bottom-4 duration-300 transition-all",
        hasRightColumnContent ? "max-w-4xl" : "max-w-md"
      )}>
        
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-white/5">
          <div 
            className="w-12 h-12 rounded-2xl flex items-center justify-center shadow-inner border transition-all duration-300"
            style={{ 
              backgroundColor: `${companyColor}15`, 
              borderColor: `${companyColor}30`,
              color: companyColor 
            }}
          >
            <Building2 className="w-6 h-6 animate-pulse" />
          </div>
          <button onClick={onClose} className="p-2.5 rounded-xl bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-gray-550 dark:text-gray-400 transition-all active:scale-95">
            <X size={18} />
          </button>
        </div>

        {/* Scrollable Container */}
        <div className="flex-1 overflow-y-auto custom-scrollbar pr-1 my-3">
          
          <div className={cn(
            "grid grid-cols-1 gap-6",
            hasRightColumnContent && "lg:grid-cols-2"
          )}>
            
            {/* Left Column / Core Cadastre */}
            <div className="flex flex-col gap-5 justify-between h-full">
              <div className="flex flex-col gap-5">
                {/* Info Blocks */}
                <div className="flex flex-col gap-2 mt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg md:text-xl font-extrabold text-[#111b21] dark:text-[#e9edef] leading-tight break-words tracking-tight">
                      {contact.fantasy_name || contact.name || contact.custom_name || 'Empresa'}
                    </h2>
                    
                    {/* Tipo de Contato Badge */}
                    {(() => {
                      if (contact.document_type === 'cnpj') {
                        return (
                          <span 
                            className="inline-flex items-center gap-1.5 px-3 py-1 border rounded-full text-[10px] font-black uppercase tracking-wider select-none shadow-sm transition-all duration-300"
                            style={{ backgroundColor: `${companyColor}15`, borderColor: `${companyColor}30`, color: companyColor }}
                            title="Este contato representa a própria empresa (Matriz/Filial)"
                          >
                            🏢 CNPJ (Empresa)
                          </span>
                        );
                      }
                      if (contact.document_type === 'cpf') {
                        return (
                          <span 
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-blue-500/10 border border-blue-500/20 text-blue-600 dark:text-blue-400 select-none shadow-sm"
                            title="Pessoa Física"
                          >
                            👤 CPF
                          </span>
                        );
                      }
                      return (
                        <span 
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-slate-500/10 border border-slate-500/20 text-slate-500 dark:text-slate-400 select-none shadow-sm"
                          title="Contato regular ou colaborador vinculado"
                        >
                          📞 Contato
                        </span>
                      );
                    })()}
                  </div>

                  {contact.document_type === 'cnpj' && (
                    <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-bold leading-none flex items-center gap-1">
                      • Contato principal da própria empresa
                    </p>
                  )}

                  {/* Associated Companies list for collaborators */}
                  {contact.document_type !== 'cnpj' && (() => {
                    const linked = (contact.company_ids || [])
                      .map((id: string) => allAvailableCompanies.find(c => c.id === id))
                      .filter(Boolean);
                    
                    if (linked.length > 0) {
                      return (
                        <div className="flex flex-wrap gap-1.5 mt-0.5">
                          {linked.map((comp: any) => {
                            const compGroup = (contactGroups || []).find((g: any) => (comp.tags || []).includes(g.id));
                            const cColor = compGroup?.color || '#3b82f6';
                            return (
                              <span 
                                key={comp.id}
                                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10.5px] font-bold text-white shadow-sm transition-all duration-300"
                                style={{ backgroundColor: cColor }}
                                title={`Empresa vinculada: ${comp.name}`}
                              >
                                🏢 {comp.fantasy_name || comp.name}
                              </span>
                            );
                          })}
                        </div>
                      );
                    }
                    return (
                      <p className="text-[11px] text-slate-500 dark:text-gray-400 font-semibold leading-none flex items-center gap-1">
                        • Colaborador ou contato comum
                      </p>
                    );
                  })()}

                  {(contact.fantasy_name && contact.name) && (
                    <p className="text-xs text-slate-500 dark:text-[#8696a0] leading-snug break-words mt-1">
                      {contact.name}
                    </p>
                  )}
                  {(!contact.fantasy_name && contact.custom_name && contact.name) && (
                    <p className="text-xs text-slate-500 dark:text-[#8696a0] leading-snug break-words mt-1">
                      {contact.name}
                    </p>
                  )}
                </div>

                {/* Ficha Cadastral Wrapper */}
                <div className="flex flex-col gap-2">
                  <p className="text-[10px] uppercase tracking-wider font-extrabold text-slate-555 dark:text-slate-400 pl-1">Ficha Cadastral</p>
                  <div className="flex flex-col gap-4 bg-slate-50/80 dark:bg-black/20 p-5 rounded-2xl border border-slate-100 dark:border-white/5">
                    
                    {/* CNPJ / CPF Section */}
                    {contact.document_type === 'cnpj' ? (
                      <>
                        <div className="flex items-start justify-between group">
                          <div className="flex items-start gap-3.5 w-full">
                            <div className="p-2.5 bg-white dark:bg-white/5 rounded-xl shadow-sm text-emerald-600 dark:text-emerald-500 shrink-0 mt-0.5">
                              <FileText size={16} />
                            </div>
                            {editingCnpj ? (
                              <div className="flex items-center gap-2 w-full pr-2">
                                <input
                                  type="text"
                                  placeholder="CNPJ ou CPF"
                                  value={cnpjInput}
                                  onChange={e => setCnpjInput(e.target.value)}
                                  className="w-full bg-white dark:bg-[#202c33] border border-emerald-500/40 rounded-lg px-2.5 py-1 text-xs text-[#111b21] dark:text-[#e9edef] font-mono focus:outline-none focus:border-emerald-500"
                                  autoFocus
                                />
                                <button 
                                  onClick={handleSaveCnpj} 
                                  disabled={savingCnpj} 
                                  className="p-1.5 rounded bg-emerald-500 hover:bg-emerald-600 text-white transition-colors"
                                >
                                  {savingCnpj ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                                </button>
                                <button 
                                  onClick={() => { setEditingCnpj(false); setCnpjInput(contact.document_number || ''); }} 
                                  className="p-1.5 rounded bg-slate-200 dark:bg-white/5 hover:bg-slate-300 dark:hover:bg-white/10 text-gray-500 transition-colors"
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            ) : (
                              <div className="flex flex-col w-full min-w-0">
                                <div className="flex items-center justify-between">
                                  <span className="text-[9px] uppercase font-bold tracking-wider text-slate-400">CNPJ / CPF</span>
                                  <button 
                                    onClick={() => { setEditingCnpj(true); setCnpjInput(contact.document_number || ''); }}
                                    className="p-1 text-slate-400 hover:text-emerald-500 transition-colors rounded hover:bg-black/5 dark:hover:bg-white/5"
                                    title="Editar Documento"
                                  >
                                    <Pencil size={11} />
                                  </button>
                                </div>
                                <span className="text-xs font-mono font-semibold text-[#111b21] dark:text-[#e9edef] mt-0.5">
                                  {contact.document_number ? formatDocument(contact.document_number) : 'Não informado'}
                                </span>
                              </div>
                            )}
                          </div>
                          {!editingCnpj && contact.document_number && (
                            <button onClick={handleCopyDoc} className="p-2 text-slate-400 hover:text-emerald-500 transition-all bg-white dark:bg-[#202c33] rounded-lg shadow-sm border border-slate-100 dark:border-white/5 opacity-0 group-hover:opacity-100 focus:opacity-100 shrink-0">
                              {copiedDoc ? <CheckCircle2 size={15} className="text-emerald-500 animate-in zoom-in-50" /> : <Copy size={15} />}
                            </button>
                          )}
                        </div>

                        <div className="h-px w-full bg-gradient-to-r from-transparent via-slate-200/60 dark:via-gray-800 to-transparent my-1"></div>
                      </>
                    ) : (
                      <>
                        <div className="flex items-start justify-between group">
                          <div className="flex items-start gap-3.5 w-full">
                            <div className="p-2.5 bg-white dark:bg-white/5 rounded-xl shadow-sm text-emerald-600 dark:text-emerald-500 shrink-0 mt-0.5">
                              <Building size={16} />
                            </div>
                            {editingCnpj ? (
                              <div className="flex flex-col gap-2.5 w-full pr-2">
                                <div className="flex flex-col gap-1 relative" ref={companySelectRef}>
                                  <span className="text-[9px] uppercase font-bold text-slate-400">Associar a uma Empresa</span>
                                  
                                  <div className="relative">
                                    <input
                                      type="text"
                                      placeholder="Buscar por Nome, Fantasia ou CNPJ..."
                                      value={searchCompanyQuery}
                                      onChange={(e) => {
                                        setSearchCompanyQuery(e.target.value);
                                        setDropdownOpen(true);
                                      }}
                                      onFocus={() => setDropdownOpen(true)}
                                      className="w-full bg-white dark:bg-[#202c33] border border-slate-200 dark:border-white/10 rounded-lg pl-2.5 pr-8 py-1.5 text-xs text-[#111b21] dark:text-[#e9edef] focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
                                    />
                                    {searchCompanyQuery && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setSearchCompanyQuery('');
                                          setSelectedCompanyId('');
                                        }}
                                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-500 dark:hover:text-slate-200 p-0.5 rounded-full"
                                        title="Limpar seleção"
                                      >
                                        <X size={11} />
                                      </button>
                                    )}
                                  </div>

                                  {dropdownOpen && (
                                    <div className="absolute left-0 right-0 top-full mt-1 max-h-48 overflow-y-auto bg-white dark:bg-[#1a2329] border border-slate-200 dark:border-white/10 rounded-xl shadow-xl z-50 divide-y divide-slate-100 dark:divide-white/5 animate-in fade-in slide-in-from-top-1 duration-150 custom-scrollbar">
                                      {(() => {
                                        const searchLower = searchCompanyQuery.toLowerCase().replace(/\D/g, '');
                                        const searchLowerText = searchCompanyQuery.toLowerCase();
                                        const filtered = allAvailableCompanies
                                          .filter(c => c.id !== contact.id && !(contact.company_ids || []).includes(c.id))
                                          .filter(c => {
                                            const nameMatch = (c.name || '').toLowerCase().includes(searchLowerText);
                                            const fantasyMatch = (c.fantasy_name || '').toLowerCase().includes(searchLowerText);
                                            const docMatch = (c.document_number || '').includes(searchLower);
                                            return nameMatch || fantasyMatch || docMatch;
                                          });

                                        return filtered.length > 0 ? (
                                          filtered.map(c => (
                                            <button
                                              key={c.id}
                                              type="button"
                                              onClick={() => {
                                                setSelectedCompanyId(c.id);
                                                setSearchCompanyQuery(c.fantasy_name || c.name);
                                                setDropdownOpen(false);
                                              }}
                                              className="w-full text-left px-3 py-2 hover:bg-emerald-500/5 dark:hover:bg-emerald-500/10 flex items-center justify-between gap-3 group transition-colors"
                                            >
                                              <div className="flex flex-col min-w-0 flex-1">
                                                <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate group-hover:text-emerald-500 transition-colors">
                                                  {c.fantasy_name || c.name}
                                                </span>
                                                {c.fantasy_name && c.name && (
                                                  <span className="text-[10px] text-slate-400 dark:text-slate-500 truncate mt-0.5">
                                                    {c.name}
                                                  </span>
                                                )}
                                              </div>
                                              {c.document_number && (
                                                <span className="shrink-0 font-mono text-[9px] font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-white/5 border border-slate-200 dark:border-white/5 px-1.5 py-0.5 rounded-md">
                                                  {formatDocument(c.document_number)}
                                                </span>
                                              )}
                                            </button>
                                          ))
                                        ) : (
                                          <div className="px-3 py-3 text-center text-xs text-slate-400 dark:text-slate-500 italic">
                                            Nenhuma empresa encontrada
                                          </div>
                                        );
                                      })()}
                                    </div>
                                  )}
                                </div>
                                
                                <div className="flex flex-col gap-1">
                                  <span className="text-[9px] uppercase font-bold text-slate-400">Associar a um Grupo</span>
                                  <select
                                    value={selectedGroupId}
                                    onChange={e => setSelectedGroupId(e.target.value)}
                                    className="w-full bg-white dark:bg-[#202c33] border border-slate-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-[#111b21] dark:text-[#e9edef] focus:outline-none"
                                  >
                                    <option value="">Selecione um Grupo...</option>
                                    {(contactGroups || [])
                                      .filter(g => !(contact.tags || []).includes(g.id))
                                      .map(g => (
                                        <option key={g.id} value={g.id}>
                                          {g.name}
                                        </option>
                                      ))}
                                  </select>
                                </div>
                                
                                <div className="flex gap-2 justify-end mt-1">
                                  <button 
                                    onClick={handleSaveAssociation} 
                                    disabled={savingCnpj} 
                                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white flex items-center gap-1 transition-all active:scale-95"
                                  >
                                    {savingCnpj ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                                    Salvar
                                  </button>
                                  <button 
                                    onClick={() => { setEditingCnpj(false); setSelectedCompanyId(''); setSelectedGroupId(''); }} 
                                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-500 dark:text-slate-400 transition-colors"
                                  >
                                    Cancelar
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-col w-full min-w-0">
                                <div className="flex items-center justify-between">
                                  <span className="text-[10px] uppercase font-bold tracking-wider text-slate-500 dark:text-slate-400">Empresa / Grupo</span>
                                  <button 
                                    onClick={() => { setEditingCnpj(true); setSelectedCompanyId(''); setSelectedGroupId(''); }}
                                    className="p-1 text-slate-400 hover:text-emerald-500 transition-colors rounded hover:bg-black/5 dark:hover:bg-white/5"
                                    title="Editar Associações"
                                  >
                                    <Pencil size={11} />
                                  </button>
                                </div>
                                
                                <div className="flex flex-col gap-1.5 mt-1.5">
                                  {/* List of associated companies */}
                                  {(() => {
                                    const linked = (contact.company_ids || [])
                                      .map((id: string) => allAvailableCompanies.find(c => c.id === id))
                                      .filter(Boolean);
                                    
                                    return linked.length > 0 ? (
                                      <div className="flex flex-wrap gap-1.5">
                                        {linked.map((comp: any) => (
                                          <span key={comp.id} className="inline-flex items-center gap-1.5 bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 pl-2.5 pr-1.5 py-1 rounded-xl text-[10.5px] font-bold shadow-sm">
                                            <Building2 size={11} className="shrink-0" />
                                            <span className="truncate max-w-[140px]">{comp.fantasy_name || comp.name}</span>
                                            {comp.document_number && (
                                              <span className="text-[9px] font-mono opacity-80 font-semibold">({formatDocument(comp.document_number)})</span>
                                            )}
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                handleRemoveCompanyAssociation(comp.id);
                                              }}
                                              className="p-0.5 hover:bg-emerald-500/20 rounded text-emerald-600 dark:text-emerald-400 shrink-0"
                                              title="Desvincular"
                                            >
                                              <X size={10} strokeWidth={2.5} />
                                            </button>
                                          </span>
                                        ))}
                                      </div>
                                    ) : (
                                      <span className="text-[11px] text-slate-400 dark:text-slate-500 italic mt-0.5">Nenhuma empresa vinculada</span>
                                    );
                                  })()}
                                  
                                  {/* List of associated groups */}
                                  {(() => {
                                    const linkedGroups = (contactGroups || [])
                                      .filter((g: any) => (contact.tags || []).includes(g.id));
                                    
                                    return linkedGroups.length > 0 ? (
                                      <div className="flex flex-wrap gap-1 mt-1">
                                        {linkedGroups.map((g: any) => (
                                          <span key={g.id} className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold text-white shadow-sm" style={{ backgroundColor: g.color || '#3b82f6' }}>
                                            <Building size={9} className="shrink-0" />
                                            <span className="truncate max-w-[120px]">{g.name}</span>
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                handleRemoveGroupAssociation(g.id);
                                              }}
                                              className="p-0.5 hover:bg-black/20 rounded text-white shrink-0"
                                              title="Remover do Grupo"
                                            >
                                              <X size={9} strokeWidth={2.5} />
                                            </button>
                                          </span>
                                        ))}
                                      </div>
                                    ) : null;
                                  })()}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="h-px w-full bg-gradient-to-r from-transparent via-slate-200/60 dark:via-gray-800 to-transparent my-1"></div>

                        {/* Documento (CNPJ / CPF) para contatos */}
                        <div className="flex items-start justify-between group">
                          <div className="flex items-start gap-3.5 w-full">
                            <div className="p-2.5 bg-white dark:bg-white/5 rounded-xl shadow-sm text-emerald-600 dark:text-emerald-500 shrink-0 mt-0.5">
                              <FileText size={16} />
                            </div>
                            {editingCnpj ? (
                              <div className="flex items-center gap-2 w-full pr-2">
                                <input
                                  type="text"
                                  placeholder="CNPJ ou CPF do contato"
                                  value={cnpjInput}
                                  onChange={e => setCnpjInput(e.target.value)}
                                  className="w-full bg-white dark:bg-[#202c33] border border-emerald-500/40 rounded-lg px-2.5 py-1 text-xs text-[#111b21] dark:text-[#e9edef] font-mono focus:outline-none focus:border-emerald-500"
                                  autoFocus
                                />
                                <button 
                                  onClick={handleSaveCnpj} 
                                  disabled={savingCnpj} 
                                  className="p-1.5 rounded bg-emerald-500 hover:bg-emerald-600 text-white transition-colors"
                                >
                                  {savingCnpj ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                                </button>
                                <button 
                                  onClick={() => { setEditingCnpj(false); setCnpjInput(contact.document_number || ''); }} 
                                  className="p-1.5 rounded bg-slate-200 dark:bg-white/5 hover:bg-slate-300 dark:hover:bg-white/10 text-gray-500 transition-colors"
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            ) : (
                              <div className="flex flex-col w-full min-w-0">
                                <div className="flex items-center justify-between">
                                  <span className="text-[9px] uppercase font-bold tracking-wider text-slate-400">CNPJ / CPF do Contato</span>
                                  <button 
                                    onClick={() => { setEditingCnpj(true); setCnpjInput(contact.document_number || ''); }}
                                    className="p-1 text-slate-400 hover:text-emerald-500 transition-colors rounded hover:bg-black/5 dark:hover:bg-white/5"
                                    title="Editar Documento"
                                  >
                                    <Pencil size={11} />
                                  </button>
                                </div>
                                <span className="text-xs font-mono font-semibold text-[#111b21] dark:text-[#e9edef] mt-0.5">
                                  {contact.document_number ? formatDocument(contact.document_number) : 'Não informado'}
                                </span>
                              </div>
                            )}
                          </div>
                          {!editingCnpj && contact.document_number && (
                            <button onClick={handleCopyDoc} className="p-2 text-slate-400 hover:text-emerald-500 transition-all bg-white dark:bg-[#202c33] rounded-lg shadow-sm border border-slate-100 dark:border-white/5 opacity-0 group-hover:opacity-100 focus:opacity-100 shrink-0">
                              {copiedDoc ? <CheckCircle2 size={15} className="text-emerald-500 animate-in zoom-in-50" /> : <Copy size={15} />}
                            </button>
                          )}
                        </div>

                        <div className="h-px w-full bg-gradient-to-r from-transparent via-slate-200/60 dark:via-gray-800 to-transparent my-1"></div>
                      </>
                    )}

                    {/* Celular Section */}
                    <div className="flex items-start justify-between group">
                      <div className="flex items-start gap-3.5">
                        <div className="p-2.5 bg-white dark:bg-white/5 rounded-xl shadow-sm text-emerald-600 dark:text-emerald-500 shrink-0 mt-0.5">
                          <Phone size={16} />
                        </div>
                        <div className="flex flex-col">
                          <span className="text-[9px] uppercase font-bold tracking-wider text-slate-400">Celular</span>
                          <span className="text-xs font-mono font-semibold text-[#111b21] dark:text-[#e9edef] mt-0.5">
                            {contact.phone ? formatPhone(contact.phone) : 'Não informado'}
                          </span>
                        </div>
                      </div>
                      {contact.phone && (
                        <button onClick={handleCopyPhone} className="p-2 text-slate-400 hover:text-emerald-500 transition-all bg-white dark:bg-[#202c33] rounded-lg shadow-sm border border-slate-100 dark:border-white/5 opacity-0 group-hover:opacity-100 focus:opacity-100">
                          {copiedPhone ? <CheckCircle2 size={15} className="text-emerald-500 animate-in zoom-in-50" /> : <Copy size={15} />}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Action Buttons (Sticky at bottom of Left Column) */}
                <div className="pt-3 border-t border-slate-100 dark:border-white/5 flex flex-col gap-2.5 mt-auto">
                  <button 
                    onClick={() => window.open(`https://mensalidadedatadivas.vercel.app/?e=${rawCnpj || ''}`, '_blank')}
                    className="w-full flex items-center justify-center gap-2 py-3.5 px-4 bg-[#00a884] hover:bg-emerald-600 active:scale-[0.98] text-white rounded-2xl font-bold shadow-md shadow-emerald-500/10 hover:shadow-emerald-500/20 transition-all duration-200 group cursor-pointer"
                  >
                    <CircleDollarSign size={16} className="group-hover:rotate-12 transition-transform" />
                    <span>Ver Faturamento (NF-e)</span>
                    <ExternalLink size={14} className="ml-auto opacity-75 group-hover:opacity-100 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 transition-all" />
                  </button>

                  {onClearAssociation && (
                    (parentContact && parentContact.company_ids?.includes(contact.id)) ||
                    (contact.company_ids && contact.company_ids.length > 0) ||
                    !!contact.fantasy_name
                  ) && (
                    <button 
                      onClick={onClearAssociation}
                      className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-rose-500/5 hover:bg-rose-500/10 text-rose-500 border border-rose-500/10 hover:border-rose-500/20 rounded-2xl font-bold text-xs transition-all duration-200 cursor-pointer"
                    >
                      <span>{(contact.company_ids && contact.company_ids.length > 0) || contact.fantasy_name ? "Desvincular Empresa" : "Desvincular desta Empresa"}</span>
                    </button>
                  )}
                </div>

              </div>
            </div>

            {/* Right Column / Dynamic Info */}
            {hasRightColumnContent && (
              <div className="flex flex-col gap-5 lg:border-l lg:border-slate-100 dark:lg:border-white/5 lg:pl-6">
                
                {/* Group Companies */}
                {matchingGroups.length > 0 && groupCompanies.length > 0 && (
                  <div className="flex flex-col gap-2.5 animate-in fade-in duration-500 bg-gradient-to-br from-indigo-500/5 to-purple-500/5 dark:from-indigo-500/10 dark:to-purple-500/10 border border-indigo-500/15 rounded-3xl p-4 shadow-sm">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="p-2 bg-gradient-to-tr from-indigo-500 to-purple-500 rounded-xl text-white shadow-sm shrink-0">
                        <Building2 size={15} />
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="text-[10px] uppercase font-black tracking-wider text-indigo-600 dark:text-indigo-400">
                          Grupo Empresarial
                        </span>
                        <span className="text-[11px] font-extrabold text-slate-800 dark:text-slate-200 mt-0.5 truncate">
                          {matchingGroups.map(g => g.name).join(', ')}
                        </span>
                      </div>
                    </div>
                    
                    <div className="flex flex-col gap-2.5 pr-1">
                      {groupCompanies.map(c => (
                        <div key={c.id} className="flex flex-col p-3.5 rounded-2xl bg-white/70 dark:bg-black/20 hover:bg-white dark:hover:bg-black/35 border border-slate-100 dark:border-white/5 hover:border-indigo-500/15 dark:hover:border-indigo-500/15 transition-all">
                          <span className="text-xs font-bold text-[#111b21] dark:text-[#e9edef] truncate" title={c.fantasy_name || c.name}>
                            {c.fantasy_name || c.name}
                          </span>
                          {(c.fantasy_name && c.name) && (
                            <span className="text-[10px] text-slate-500 dark:text-[#8696a0] truncate" title={c.name}>
                              {c.name}
                            </span>
                          )}
                          <span className="text-[10px] font-mono text-slate-400 mt-1.5 flex justify-between items-center">
                            {c.document_number ? formatDocument(c.document_number) : 'CNPJ indisponível'}
                            
                            {c.document_number && (
                              <button 
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigator.clipboard.writeText(c.document_number);
                                }}
                                className="opacity-60 hover:opacity-100 hover:text-emerald-500 transition-colors p-0.5"
                                title="Copiar CNPJ"
                              >
                                <Copy size={11} />
                              </button>
                            )}
                          </span>

                          {c.document_number && (
                            <div className="mt-2.5 pt-2.5 border-t border-slate-100 dark:border-white/5">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const cleanCnpj = c.document_number.replace(/\D/g, '');
                                  window.open(`https://mensalidadedatadivas.vercel.app/?e=${cleanCnpj}`, '_blank');
                                }}
                                className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 bg-emerald-500/10 hover:bg-emerald-500/20 active:scale-[0.98] text-emerald-600 dark:text-emerald-500 rounded-xl font-bold text-[10px] transition-all duration-200"
                              >
                                <CircleDollarSign size={12} />
                                <span>Ver Faturamento</span>
                                <ExternalLink size={10} className="opacity-70 ml-auto" />
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                
                {/* Atendimentos & Tickets Container */}
                {instanceTicketMode && (
                  <div className="flex flex-col gap-3 bg-gradient-to-br from-teal-500/[0.03] to-emerald-500/[0.03] dark:from-emerald-500/[0.03] dark:to-emerald-500/[0.02] border border-emerald-500/10 rounded-3xl p-4 shadow-sm">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 bg-emerald-500/10 rounded-xl text-emerald-600 dark:text-emerald-500 shrink-0 animate-pulse">
                        <CalendarClock size={15} />
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="text-[10px] uppercase font-black tracking-wider text-emerald-600 dark:text-emerald-400">
                          Atendimentos & Tickets
                        </span>
                        <span className="text-[11px] font-bold text-slate-500 dark:text-[#8696a0]">
                          Controle de sessões de suporte
                        </span>
                      </div>
                      
                      {!activeTicket && (
                        <button
                          onClick={() => openTicketForContact(contact.id)}
                          className="ml-auto flex items-center gap-1 py-1.5 px-3 bg-[#00a884] hover:bg-emerald-600 active:scale-95 text-white rounded-xl text-[10px] font-bold transition-all shadow-sm shadow-emerald-500/10"
                        >
                          <Plus size={11} />
                          <span>Novo Ticket</span>
                        </button>
                      )}
                    </div>

                    {activeTicket ? (
                      <div className="flex flex-col gap-3.5 p-4 rounded-2xl bg-white/70 dark:bg-black/30 border border-emerald-500/15 shadow-sm">
                        {/* Active Ticket Header */}
                        <div className="flex items-center justify-between border-b border-slate-100 dark:border-white/5 pb-2">
                          <div className="flex flex-col">
                            <span className="text-[10px] font-black text-emerald-600 dark:text-emerald-400">
                              TICKET EM ABERTO: #{activeTicket.id}
                            </span>
                            <span className="text-[9px] font-mono text-slate-400 dark:text-slate-500 mt-0.5">
                              Início: {new Date(activeTicket.opened_at).toLocaleString('pt-BR')}
                            </span>
                          </div>
                          <span className="px-2 py-0.5 rounded-full text-[9px] font-black tracking-wider bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 uppercase select-none">
                            Em Andamento
                          </span>
                        </div>

                        {/* Editable Problem Description */}
                        <div className="flex flex-col gap-1.5">
                          <label className="text-[9px] font-extrabold uppercase tracking-wide text-slate-400">
                            Descrição do Problema:
                          </label>
                          <div className="flex items-start gap-2">
                            <textarea
                              value={activeTicketDesc}
                              onChange={(e) => setActiveTicketDesc(e.target.value)}
                              placeholder="Descreva o motivo do contato..."
                              className="w-full text-xs p-3 bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/5 rounded-2xl focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/10 resize-none h-[68px] font-medium leading-relaxed"
                            />
                            {activeTicketDesc !== (activeTicket.problem_description || '') && (
                              <button
                                onClick={async () => {
                                  setIsSavingDesc(true);
                                  await updateActiveTicketDescription(activeTicket.id, activeTicketDesc);
                                  setIsSavingDesc(false);
                                }}
                                disabled={isSavingDesc}
                                className="p-2 bg-[#00a884] hover:bg-emerald-600 text-white rounded-xl transition-all shadow-md shadow-emerald-500/10 shrink-0"
                                title="Salvar"
                              >
                                {isSavingDesc ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Real-time statistics */}
                        <div className="pt-2.5 border-t border-slate-100 dark:border-white/5 flex flex-col gap-2">
                          <span className="text-[9px] font-extrabold uppercase tracking-wide text-slate-400">
                            Resumo Parcial das Mensagens:
                          </span>
                          <div className="flex items-center justify-between text-xs font-semibold text-[#111b21] dark:text-gray-300">
                            <span>Total de Mensagens:</span>
                            <span className="font-bold text-slate-800 dark:text-white bg-slate-100 dark:bg-white/5 px-2 py-0.5 rounded-md font-mono">{activeTicketStats.total_messages}</span>
                          </div>
                          
                          {activeTicketStats.operators.length > 0 ? (
                            <div className="flex flex-col gap-2 mt-1">
                              <span className="text-[9px] uppercase font-black tracking-wider text-slate-400">
                                Participação dos Atendentes:
                              </span>
                              {activeTicketStats.operators.map(op => (
                                <div key={op.name} className="flex flex-col gap-1">
                                  <div className="flex justify-between text-[10px] font-semibold text-slate-650 dark:text-gray-300">
                                    <span>{op.name}</span>
                                    <span className="font-bold font-mono text-[10px]">{op.percentage}% ({op.count} msgs)</span>
                                  </div>
                                  <div className="h-1.5 w-full bg-slate-100 dark:bg-white/5 rounded-full overflow-hidden">
                                    <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${op.percentage}%` }}></div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <span className="text-[10px] text-slate-400 dark:text-slate-500 italic mt-0.5">Nenhuma mensagem dos atendentes registrada.</span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="text-center py-5 bg-black/[0.01] dark:bg-white/[0.01] border border-dashed border-slate-200 dark:border-white/10 rounded-2xl">
                        <span className="text-xs text-slate-400 dark:text-slate-500 italic">Não há ticket aberto para este cliente.</span>
                      </div>
                    )}

                    {/* Histórico Anterior */}
                    {pastTickets.length > 0 && (
                      <div className="mt-2.5 flex flex-col gap-2">
                        <button
                          onClick={() => setShowPastTickets(!showPastTickets)}
                          className="flex items-center gap-1.5 text-[10px] font-black text-slate-500 hover:text-emerald-500 transition-colors uppercase select-none w-fit"
                        >
                          <span>Histórico de Chamados ({pastTickets.length})</span>
                          <ChevronDown size={12} className={cn("transition-transform duration-200", showPastTickets && "rotate-180")} />
                        </button>

                        {showPastTickets && (
                          <div className="flex flex-col gap-2.5 max-h-[220px] overflow-y-auto pr-1 custom-scrollbar">
                            {pastTickets.map(t => {
                              const start = new Date(t.opened_at);
                              const end = t.closed_at ? new Date(t.closed_at) : null;
                              const ops = t.metadata?.operators || [];
                              const formatDateTimeSafe = (d: Date | null) => {
                                if (!d || isNaN(d.getTime())) return 'N/A';
                                return `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
                              };
                              
                              return (
                                <div key={t.id} className="flex flex-col p-3.5 rounded-2xl bg-white dark:bg-black/20 border border-slate-100 dark:border-white/5 text-[11px] gap-2.5 shadow-sm">
                                  <div className="flex justify-between items-center border-b border-slate-100 dark:border-white/5 pb-2">
                                    <span className="font-bold text-slate-800 dark:text-white">Ticket #{t.id}</span>
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-[9px] font-black text-emerald-600 dark:text-emerald-400 uppercase select-none">
                                      Resolvido
                                    </span>
                                  </div>

                                  <div className="flex flex-col gap-1 text-[10px] text-slate-500 dark:text-gray-400">
                                    <div className="flex items-center justify-between">
                                      <span className="font-bold uppercase text-[9px] text-slate-400">Início:</span>
                                      <span className="font-semibold">{formatDateTimeSafe(start)}</span>
                                    </div>
                                    {end && (
                                      <div className="flex items-center justify-between">
                                        <span className="font-bold uppercase text-[9px] text-slate-400">Fim:</span>
                                        <span className="font-semibold">{formatDateTimeSafe(end)}</span>
                                      </div>
                                    )}
                                  </div>

                                  {t.problem_description && (
                                    <div className="bg-slate-50/60 dark:bg-black/10 p-2.5 rounded-xl border border-slate-100 dark:border-white/5">
                                      <span className="font-extrabold uppercase text-[9px] text-slate-400 block mb-0.5">Descrição:</span>
                                      <p className="text-[#111b21] dark:text-slate-350 leading-normal font-medium whitespace-pre-wrap">{t.problem_description}</p>
                                    </div>
                                  )}

                                  {t.metadata?.summary && (
                                    <div className="bg-blue-500/5 p-2.5 rounded-xl border border-blue-500/10">
                                      <div className="flex items-center justify-between mb-0.5">
                                        <span className="font-extrabold uppercase text-[9px] text-blue-600 dark:text-blue-400">Resumo IA:</span>
                                        {t.metadata?.sentiment && (
                                          <span className={cn(
                                            "text-[8.5px] font-black px-2 py-0.5 rounded-md uppercase",
                                            t.metadata.sentiment === 'Positivo' ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20" :
                                            t.metadata.sentiment === 'Insatisfeito' ? "bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/20" :
                                            "bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/20"
                                          )}>
                                            Sentimento: {t.metadata.sentiment}
                                          </span>
                                        )}
                                      </div>
                                      <p className="text-[#111b21] dark:text-slate-350 leading-normal font-medium whitespace-pre-wrap">{t.metadata.summary}</p>
                                    </div>
                                  )}

                                  {t.metadata?.root_cause && (
                                    <div className="bg-amber-500/5 p-2.5 rounded-xl border border-amber-500/10">
                                      <span className="font-extrabold uppercase text-[9px] text-amber-600 dark:text-amber-400 block mb-0.5">Causa Raiz (IA):</span>
                                      <p className="text-[#111b21] dark:text-slate-350 leading-normal font-medium">{t.metadata.root_cause}</p>
                                    </div>
                                  )}

                                  {t.resolution_summary && (
                                    <div className="bg-emerald-500/5 p-2.5 rounded-xl border border-emerald-500/10">
                                      <span className="font-extrabold uppercase text-[9px] text-emerald-600 dark:text-emerald-450 block mb-0.5">Resolução:</span>
                                      <p className="text-[#111b21] dark:text-slate-350 leading-normal font-semibold whitespace-pre-wrap">{t.resolution_summary}</p>
                                    </div>
                                  )}

                                  {t.metadata?.improvement_suggestions && t.metadata.improvement_suggestions.length > 0 && (
                                    <div className="bg-purple-500/5 p-2.5 rounded-xl border border-purple-500/10 text-[10px]">
                                      <span className="font-extrabold uppercase text-[9px] text-purple-600 dark:text-purple-400 block mb-1">💡 Sugestões de Melhoria (IA):</span>
                                      <ul className="list-disc pl-4 space-y-0.5 text-slate-700 dark:text-slate-300">
                                        {t.metadata.improvement_suggestions.map((sug: string, sIdx: number) => (
                                          <li key={sIdx}>{sug}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}

                                  {t.metadata?.key_learnings && t.metadata.key_learnings.length > 0 && (
                                    <div className="bg-cyan-500/5 p-2.5 rounded-xl border border-cyan-500/10 text-[10px]">
                                      <span className="font-extrabold uppercase text-[9px] text-cyan-600 dark:text-cyan-400 block mb-1">🧠 Aprendizados para RAG / Base:</span>
                                      <ul className="list-disc pl-4 space-y-0.5 text-slate-700 dark:text-slate-300">
                                        {t.metadata.key_learnings.map((lrn: string, lIdx: number) => (
                                          <li key={lIdx}>{lrn}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}

                                  {t.metadata?.total_messages !== undefined && (
                                    <div className="pt-2 border-t border-slate-100 dark:border-white/5 flex flex-col gap-1.5 text-[10px]">
                                      <div className="flex justify-between font-semibold text-slate-600 dark:text-slate-400">
                                        <span>Total de Mensagens:</span>
                                        <span className="font-bold text-slate-800 dark:text-white font-mono">{t.metadata.total_messages}</span>
                                      </div>
                                      {ops.length > 0 && (
                                        <div className="flex flex-col gap-1 mt-1">
                                          <span className="text-[9px] uppercase font-black text-slate-400">Atendentes:</span>
                                          {ops.map((op: any) => (
                                            <div key={op.name} className="flex justify-between text-slate-550 dark:text-slate-405 font-mono text-[9px]">
                                              <span>{op.name}</span>
                                              <span className="font-bold">{op.percentage}% ({op.count} msgs)</span>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

              </div>
            )}

          </div>
        </div>

      </div>
    </div>
  );
}

interface ResolveTicketModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeTicket: any;
  contact?: any;
  onConfirm: (problemDesc: string, resolution: string, reactivateAi: boolean, summary: string, checklist: Array<{ text: string, resolved: boolean }>, errorLog?: string | null, aiSummaryData?: any) => Promise<void>;
}

export function ResolveTicketModal({ isOpen, onClose, activeTicket, contact, onConfirm }: ResolveTicketModalProps) {
  const [problemDesc, setProblemDesc] = useState('');
  const [summary, setSummary] = useState('');
  const [resolution, setResolution] = useState('');
  const [reactivateAi, setReactivateAi] = useState(true);
  const [loading, setLoading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [isResolutionExpanded, setIsResolutionExpanded] = useState(false);
  const [checklist, setChecklist] = useState<Array<{ text: string, resolved: boolean }>>([]);
  const [errorLog, setErrorLog] = useState<string | null>(null);
  const [aiSummaryData, setAiSummaryData] = useState<{
    sentiment?: 'Positivo' | 'Neutro' | 'Insatisfeito';
    root_cause?: string;
    improvement_suggestions?: string[];
    key_learnings?: string[];
  } | null>(null);

  // Calculate session statistics and duration in real time
  const ticketStats = React.useMemo(() => {
    if (!activeTicket || !contact?.messages) {
      return { total_messages: 0, total_human_messages: 0, operators: [], duration: '' };
    }
    const start = new Date(activeTicket.opened_at);
    const ticketMsgs = contact.messages.filter((m: any) => {
      const ts = new Date(m.timestamp || m.created_at);
      return ts >= start;
    });

    const stats: Record<string, number> = {};
    let totalHuman = 0;

    ticketMsgs.forEach((m: any) => {
      const text = (m.text || m.text_content || '').trim();
      if (!text) return;

      let foundAgentName = '';
      
      // Match explicit markdown signature like *Name:*
      const matchAsterisk = text.match(/^\*([^*:\n]+):\*/);
      if (matchAsterisk) {
        foundAgentName = matchAsterisk[1].trim();
      } else {
        // Match raw newline-based signatures (e.g. Marcos Calixto\nA não ser...)
        const lines = text.split('\n');
        const firstLine = lines[0].trim();
        const cleanFirstLine = firstLine.replace(/:$/, '').trim();
        const isNamePattern = /^[A-Z\u00C0-\u00FF][a-z\u00E0-\u00FC]+(?:\s+[A-Z\u00C0-\u00FF][a-z\u00E0-\u00FC]+){0,2}$/.test(cleanFirstLine);
        if (lines.length > 1 && isNamePattern && cleanFirstLine.length >= 3 && cleanFirstLine.length <= 25) {
          foundAgentName = cleanFirstLine;
        }
      }

      if (foundAgentName) {
        stats[foundAgentName] = (stats[foundAgentName] || 0) + 1;
        totalHuman++;
      } else if (m.sender === 'human' || m.sender_type === 'human' || m.sender === 'me' || m.sender_type === 'me') {
        const fallbackName = m.created_by_name || 'Agente';
        stats[fallbackName] = (stats[fallbackName] || 0) + 1;
        totalHuman++;
      }
    });

    const operators = Object.entries(stats).map(([name, count]) => ({
      name,
      count,
      percentage: totalHuman > 0 ? Math.round((count / totalHuman) * 100) : 0
    })).sort((a, b) => b.count - a.count);

    const diffMs = new Date().getTime() - start.getTime();
    const diffHrs = Math.floor(diffMs / 3600000);
    const diffMins = Math.floor((diffMs % 3600000) / 60000);
    const duration = diffHrs > 0 ? `${diffHrs}h ${diffMins}m` : `${diffMins} min`;

    return {
      total_messages: ticketMsgs.length,
      total_human_messages: totalHuman,
      operators,
      duration
    };
  }, [activeTicket, contact, isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const preserveHumanPause = shouldPreserveHumanAiPauseOnResolve(contact);
    setReactivateAi(!preserveHumanPause);

    if (activeTicket) {
      setProblemDesc(activeTicket.problem_description || '');
      setSummary(activeTicket.metadata?.summary || '');
      setChecklist(activeTicket.metadata?.checklist || []);
    } else {
      setProblemDesc('');
      setSummary('');
      setChecklist([]);
    }
    setResolution('');
    setIsResolutionExpanded(false);
    setErrorLog(null);

    // Trigger Gemini AI ticket auto-analysis
    if (geminiService.isConfigured() && activeTicket && !contact?.exclude_reports) {
      setAnalyzing(true);
      
      // Transcrever áudios pendentes assincronamente e rodar a análise
      const processAndAnalyze = async () => {
        try {
          const { supabase } = await import('../services/supabase');
          const { data: dbMsgs } = await supabase
            .from('messages')
            .select('id, text_content, sender_type, timestamp, transcription, message_type, media_url')
            .eq('conversation_id', (contact.conv_id && /^[0-9a-f-]{36}$/i.test(contact.conv_id)) ? contact.conv_id : '00000000-0000-0000-0000-000000000000')
            .gte('timestamp', activeTicket.opened_at)
            .order('timestamp', { ascending: true });

          const ticketMsgs = dbMsgs || [];
          const { geminiService } = await import('../services/geminiService');
          const processedMsgs = [];

          for (const m of ticketMsgs) {
            let text = (m.text_content || '').trim();
            const isAudio = m.message_type === 'audio' || text === '🎵 Áudio';

            if (isAudio) {
              if (m.transcription) {
                text = `🎵 Áudio (Transcrito): "${m.transcription}"`;
              } else {
                const audioUrl = m.media_url;
                if (audioUrl) {
                  try {
                    const transcribedText = await geminiService.transcribeAudio(audioUrl);
                    // Atualizar no Supabase
                    await supabase
                      .from('messages')
                      .update({ transcription: transcribedText })
                      .eq('id', m.id);

                    text = `🎵 Áudio (Transcrito): "${transcribedText}"`;
                    m.transcription = transcribedText;
                  } catch (transcribeErr) {
                    console.error("Erro ao transcrever áudio no fechamento:", transcribeErr);
                    text = `🎵 Áudio (Falha ao transcrever)`;
                  }
                } else {
                  text = `🎵 Áudio (Mídia indisponível)`;
                }
              }
            }

            let isHuman = m.sender_type === 'human';
            if (!isHuman && text) {
              const matchAsterisk = text.match(/^\*([^*:\n]+):\*/);
              if (matchAsterisk) {
                isHuman = true;
              } else {
                const lines = text.split('\n');
                const firstLine = lines[0].trim();
                const cleanFirstLine = firstLine.replace(/:$/, '').trim();
                const isNamePattern = /^[A-Z\u00C0-\u00FF][a-z\u00E0-\u00FC]+(?:\s+[A-Z\u00C0-\u00FF][a-z\u00E0-\u00FC]+){0,2}$/.test(cleanFirstLine);
                if (lines.length > 1 && isNamePattern && cleanFirstLine.length >= 3 && cleanFirstLine.length <= 25) {
                  isHuman = true;
                }
              }
            }

            processedMsgs.push({
              sender: isHuman ? 'human' : 'client',
              text: text,
              timestamp: new Date(m.timestamp).toLocaleString('pt-BR')
            });
          }

          const currentUserEmail = typeof window !== 'undefined' ? (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')) : null;
          const currentUserName = typeof window !== 'undefined' ? (localStorage.getItem('current_user_name') || sessionStorage.getItem('current_user_name')) : null;
          const operatorName = currentUserName || currentUserEmail || 'Atendente';

          const result = await geminiService.generateTicketAnalysis({
            opened_at: new Date(activeTicket.opened_at).toLocaleString('pt-BR'),
            closed_at: new Date().toLocaleString('pt-BR'),
            operators: ticketStats.operators,
            closed_by: operatorName,
            messages: processedMsgs
          });

          if (result.problem_description) setProblemDesc(result.problem_description);
          if (result.summary) setSummary(result.summary);
          if (result.problems_checklist) setChecklist(result.problems_checklist);
          if (result.resolution_summary) setResolution(result.resolution_summary);
          if (result.error_log) setErrorLog(result.error_log);
          setAiSummaryData({
            sentiment: result.sentiment,
            root_cause: result.root_cause,
            improvement_suggestions: result.improvement_suggestions,
            key_learnings: result.key_learnings
          });
        } catch (err: any) {
          console.error("Erro na análise automática do ticket:", err);
          setErrorLog(err?.message || String(err));
        } finally {
          setAnalyzing(false);
        }
      };

      processAndAnalyze();
    } else if (!geminiService.isConfigured()) {
      setErrorLog("Chave de API do Gemini não configurada nas Configurações.");
    }
  }, [activeTicket, isOpen, contact, ticketStats.operators]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolution.trim()) {
      alert('Por favor, informe como o atendimento foi resolvido.');
      return;
    }
    setLoading(true);
    try {
      await onConfirm(problemDesc, resolution, reactivateAi, summary, checklist, errorLog, aiSummaryData);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40 dark:bg-black/60 backdrop-blur-md animate-in fade-in duration-300" onClick={onClose} />
      
      <div className="relative w-full max-w-lg bg-white/95 dark:bg-[#111b21]/95 backdrop-blur-xl border border-white/40 dark:border-white/10 rounded-[32px] shadow-2xl p-6 flex flex-col gap-4.5 animate-in zoom-in-95 slide-in-from-bottom-4 duration-300">
        
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2.5 bg-gradient-to-tr from-emerald-500 to-teal-500 rounded-2xl text-white shadow-sm shrink-0">
              <CalendarClock size={20} />
            </div>
            <div className="flex flex-col">
              <h3 className="text-sm font-black text-gray-900 dark:text-white uppercase tracking-wider flex items-center gap-1.5">
                Encerrar Atendimento
              </h3>
              <p className="text-[10px] font-bold text-gray-400 flex items-center gap-1">
                {activeTicket ? `Resolvendo Ticket #${activeTicket.id}` : 'Resolvendo conversa'}
                {analyzing && <span className="text-[9px] text-emerald-500 font-extrabold uppercase animate-pulse ml-1">(Luna IA Analisando...)</span>}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-full bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 text-gray-550 transition-colors">
            <X size={16} />
          </button>
        </div>

        {/* Metadados Preenchidos Automaticamente */}
        {activeTicket && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50/50 dark:bg-white/5 border border-slate-100 dark:border-white/5 p-3 rounded-2xl text-[11px] shadow-inner text-left">
            <div className="flex flex-col p-2 bg-white dark:bg-black/20 rounded-xl border border-black/5 dark:border-white/5">
              <span className="text-gray-400 font-extrabold uppercase text-[8px] tracking-wider">Abertura</span>
              <span className="font-semibold text-gray-700 dark:text-gray-200 mt-0.5 truncate">
                {new Date(activeTicket.opened_at).toLocaleDateString('pt-BR')} {new Date(activeTicket.opened_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
            
            <div className="flex flex-col p-2 bg-white dark:bg-black/20 rounded-xl border border-black/5 dark:border-white/5">
              <span className="text-gray-400 font-extrabold uppercase text-[8px] tracking-wider">Duração</span>
              <span className="font-semibold text-gray-700 dark:text-gray-200 mt-0.5">
                {ticketStats.duration}
              </span>
            </div>

            <div className="flex flex-col p-2 bg-white dark:bg-black/20 rounded-xl border border-black/5 dark:border-white/5">
              <span className="text-gray-400 font-extrabold uppercase text-[8px] tracking-wider">Mensagens</span>
              <span className="font-semibold text-gray-700 dark:text-gray-200 mt-0.5">
                {ticketStats.total_messages} trocadas
              </span>
            </div>

            <div className="flex flex-col p-2 bg-white dark:bg-black/20 rounded-xl border border-black/5 dark:border-white/5">
              <span className="text-gray-400 font-extrabold uppercase text-[8px] tracking-wider">Atendentes</span>
              <div className="flex flex-wrap gap-1 mt-1 max-h-[24px] overflow-y-auto custom-scrollbar">
                {ticketStats.operators.length > 0 ? (
                  ticketStats.operators.map(op => (
                    <span key={op.name} className="px-1.5 py-0.5 bg-emerald-500/10 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 rounded-md font-bold text-[8px] truncate">
                      {op.name} ({op.percentage}%)
                    </span>
                  ))
                ) : (
                  <span className="text-gray-400 italic text-[9px]">Nenhum</span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Form */}
        <form onSubmit={handleSubmit} className="flex flex-col gap-4 text-left">
          {contact?.exclude_reports && (
            <div className="bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:text-rose-400 p-3 rounded-2xl text-[10px] leading-relaxed font-sans shrink-0 flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0 text-rose-500" />
              <span className="font-extrabold uppercase tracking-wide">
                Este contato está configurado para não gerar relatórios nem análises de I.A.
              </span>
            </div>
          )}

          {/* Descrição do Problema */}
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] uppercase font-black tracking-wider text-gray-450 flex items-center gap-1.5">
              <span>Descrição do Problema</span>
              {contact?.exclude_reports ? (
                <span className="text-[8px] bg-rose-500/15 text-rose-600 dark:text-rose-455 px-1.5 py-0.5 rounded font-black tracking-normal uppercase">I.A. Inativa (Ignorado)</span>
              ) : (
                <span className="text-[8px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 rounded font-black tracking-normal">Preenchido com IA</span>
              )}
            </label>
            <div className="relative">
              <textarea
                value={problemDesc}
                onChange={(e) => setProblemDesc(e.target.value)}
                placeholder={analyzing ? "Luna IA analisando a conversa..." : "Descreva o motivo do chamado (opcional)..."}
                disabled={analyzing}
                className={cn(
                  "w-full text-xs px-3.5 py-2.5 bg-black/[0.02] dark:bg-white/[0.02] border border-black/15 dark:border-white/10 rounded-2xl focus:outline-none focus:border-emerald-500 resize-none h-[54px] font-medium leading-normal font-sans scrollbar-thin",
                  analyzing && "opacity-60 animate-pulse"
                )}
              />
              {analyzing && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/5 dark:bg-white/5 rounded-2xl">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-600 dark:text-emerald-400">
                    <Loader2 size={14} className="animate-spin" />
                    <span>IA Analisando...</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Resumo */}
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] uppercase font-black tracking-wider text-gray-450 flex items-center gap-1.5">
              <span>Resumo</span>
              {contact?.exclude_reports ? (
                <span className="text-[8px] bg-rose-500/15 text-rose-600 dark:text-rose-455 px-1.5 py-0.5 rounded font-black tracking-normal uppercase">I.A. Inativa (Ignorado)</span>
              ) : (
                <span className="text-[8px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 rounded font-black tracking-normal">Preenchido com IA</span>
              )}
            </label>
            <div className="relative">
              <textarea
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder={analyzing ? "Luna IA gerando o resumo..." : "Resumo rápido do chamado..."}
                disabled={analyzing}
                className={cn(
                  "w-full text-xs p-3.5 bg-black/[0.02] dark:bg-white/[0.02] border border-black/15 dark:border-white/10 rounded-2xl focus:outline-none focus:border-emerald-500 resize-none h-[72px] font-medium leading-relaxed font-sans scrollbar-thin",
                  analyzing && "opacity-60 animate-pulse"
                )}
              />
              {analyzing && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/5 dark:bg-white/5 rounded-2xl">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-600 dark:text-emerald-400">
                    <Loader2 size={14} className="animate-spin" />
                    <span>IA Resumindo...</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Checklist de Problemas Abordados */}
          <div className="flex flex-col gap-2 bg-slate-50/30 dark:bg-white/5 border border-slate-100 dark:border-white/5 p-3.5 rounded-2xl">
            <label className="text-[10px] uppercase font-black tracking-wider text-gray-450 flex items-center gap-1.5 justify-between">
              <span>Problemas Abordados & Checklist</span>
              {contact?.exclude_reports ? (
                <span className="text-[8px] bg-rose-500/15 text-rose-600 dark:text-rose-455 px-1.5 py-0.5 rounded font-black tracking-normal uppercase">I.A. Inativa (Ignorado)</span>
              ) : (
                <span className="text-[8px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 rounded font-black tracking-normal">Preenchido com IA</span>
              )}
            </label>
            
            {analyzing ? (
              <div className="py-4 text-center text-xs text-gray-400 italic">Identificando problemas no histórico...</div>
            ) : checklist.length > 0 ? (
              <div className="flex flex-col gap-2 max-h-[140px] overflow-y-auto custom-scrollbar pr-1">
                {checklist.map((item, idx) => (
                  <div key={idx} className="flex items-center justify-between gap-3 bg-white dark:bg-black/20 p-2.5 rounded-xl border border-black/5 dark:border-white/5 hover:border-emerald-500/20 transition-all text-left">
                    <input
                      type="text"
                      value={item.text}
                      onChange={(e) => {
                        const newChecklist = [...checklist];
                        newChecklist[idx].text = e.target.value;
                        setChecklist(newChecklist);
                      }}
                      className="bg-transparent border-none text-xs text-gray-700 dark:text-gray-200 font-medium focus:outline-none focus:ring-0 p-0 flex-grow"
                    />
                    
                    <button
                      type="button"
                      onClick={() => {
                        const newChecklist = [...checklist];
                        newChecklist[idx].resolved = !newChecklist[idx].resolved;
                        setChecklist(newChecklist);
                      }}
                      className={cn(
                        "px-2.5 py-1 rounded-lg text-[9px] font-black uppercase transition-all duration-200 border shrink-0",
                        item.resolved 
                          ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20" 
                          : "bg-red-500/10 border-red-500/25 text-red-600 dark:text-red-400 hover:bg-red-500/20"
                      )}
                    >
                      {item.resolved ? "Resolvido" : "Pendente"}
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-2 text-center text-xs text-gray-400 italic">Nenhum problema identificado automaticamente.</div>
            )}
          </div>

          {/* Resolução / Solução Aplicada (Menu Suspenso/Colapsável) */}
          <div className="flex flex-col gap-1.5 border border-black/5 dark:border-white/5 rounded-2xl overflow-hidden bg-black/[0.01] dark:bg-white/[0.01]">
            <button
              type="button"
              onClick={() => setIsResolutionExpanded(!isResolutionExpanded)}
              className="flex items-center justify-between p-3.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors text-left"
            >
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] uppercase font-black tracking-wider text-gray-455">
                  Resolução / Solução Aplicada
                </span>
                <span className="text-red-500 text-[12px] font-bold">*</span>
                <span className="text-[8px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 rounded font-black tracking-normal">
                  Preenchido com IA
                </span>
              </div>
              <ChevronDown size={16} className={cn("text-gray-400 transition-transform duration-200", isResolutionExpanded && "rotate-180")} />
            </button>
            
            {isResolutionExpanded && (
              <div className="px-3.5 pb-3.5 animate-in fade-in slide-in-from-top-1 duration-200">
                <div className="relative">
                  <textarea
                    value={resolution}
                    onChange={(e) => setResolution(e.target.value)}
                    placeholder={analyzing ? "Luna IA gerando a solução detalhada..." : "Escreva como o problema foi solucionado..."}
                    disabled={analyzing}
                    className={cn(
                      "w-full text-xs p-3.5 bg-black/[0.02] dark:bg-white/[0.02] border border-emerald-500/30 dark:border-emerald-500/20 rounded-2xl focus:outline-none focus:border-emerald-500 resize-none h-[175px] font-semibold leading-relaxed font-sans scrollbar-thin",
                      analyzing && "opacity-60 animate-pulse"
                    )}
                    required
                  />
                  {analyzing && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/5 dark:bg-white/5 rounded-2xl">
                      <div className="flex items-center gap-2 text-xs font-bold text-emerald-600 dark:text-emerald-400">
                        <Loader2 size={14} className="animate-spin" />
                        <span>IA Resumindo...</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Reactivate AI Toggle */}
          <div className="flex items-center justify-between p-3.5 bg-gradient-to-r from-emerald-500/5 to-teal-500/5 border border-emerald-500/10 rounded-2xl">
            <div className="flex items-center gap-2.5">
              <div className="p-2 bg-emerald-500/10 rounded-xl text-emerald-600 dark:text-emerald-400 shrink-0">
                <BrainCircuit size={16} />
              </div>
              <div className="flex flex-col text-left">
                <span className="text-[11px] font-bold text-gray-800 dark:text-white leading-none">
                  Reativar Inteligência Luna
                </span>
                <span className={cn("text-[9px] mt-1 leading-normal", shouldPreserveHumanAiPauseOnResolve(contact) ? "text-amber-500 font-medium" : "text-gray-400")}>
                  {isContactDefinitivelyPaused(contact)
                    ? "Contato pausado definitivamente. Ative apenas se desejar reabilitar a IA."
                    : shouldPreserveHumanAiPauseOnResolve(contact)
                      ? "Atendente interagiu recentemente — IA permanece em espera para não atropelar sua conversa."
                      : "Permite que a IA volte a responder o cliente automaticamente."}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReactivateAi(!reactivateAi)}
              className={cn(
                "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                reactivateAi ? "bg-[#00a884]" : "bg-gray-300 dark:bg-gray-700"
              )}
            >
              <span
                className={cn(
                  "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out",
                  reactivateAi ? "translate-x-4" : "translate-x-0"
                )}
              />
            </button>
          </div>

          {/* Action buttons */}
          <div className="flex items-center gap-2 mt-1">
            <button
              type="button"
              onClick={onClose}
              className="w-1/2 py-3.5 px-4 bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 text-gray-755 dark:text-gray-250 rounded-2xl font-bold transition-all text-xs"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading || analyzing}
              className="w-1/2 py-3.5 px-4 bg-gradient-to-tr from-emerald-500 to-teal-500 text-white rounded-2xl font-bold shadow-lg shadow-emerald-500/25 transition-all text-xs flex items-center justify-center gap-2 hover:scale-[1.01] active:scale-[0.99] disabled:opacity-50"
            >
              {loading ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <>
                  <Check size={16} />
                  <span>Encerrar Ticket</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface ClosedTicketsDashboardProps {
  tickets: any[];
}

export function ClosedTicketsDashboard({ tickets }: ClosedTicketsDashboardProps) {
  // 1. Productivity metrics
  const totalTickets = tickets.length;
  
  // Average messages per ticket
  let totalMessagesCount = 0;
  tickets.forEach(t => {
    totalMessagesCount += t.metadata?.total_messages || 0;
  });
  const avgMessages = totalTickets > 0 ? Math.round(totalMessagesCount / totalTickets) : 0;

  // AI Failure count
  const aiFailures = tickets.filter(t => 
    t.metadata?.error_log || 
    t.problem_description === "Erro no processamento do problem." || 
    t.metadata?.summary === "Erro ao gerar resumo da solução."
  ).length;
  const aiFailureRate = totalTickets > 0 ? Math.round((aiFailures / totalTickets) * 100) : 0;

  // Reopened tickets count
  const contactTicketCounts = new Map<string, number>();
  let reopenedCount = 0;
  tickets.forEach(t => {
    if (t.contact_id) {
      const cnt = contactTicketCounts.get(t.contact_id) || 0;
      if (cnt > 0) reopenedCount++;
      contactTicketCounts.set(t.contact_id, cnt + 1);
    }
  });

  // 2. Mean Time to Resolution (MTTR)
  let totalMins = 0;
  tickets.forEach(t => {
    const start = new Date(t.opened_at);
    const end = t.closed_at ? new Date(t.closed_at) : new Date();
    totalMins += (end.getTime() - start.getTime()) / 60000;
  });
  const avgDurationMins = totalTickets > 0 ? Math.round(totalMins / totalTickets) : 0;
  const formatMins = (mins: number) => {
    if (mins < 60) return `${mins} min`;
    const hrs = Math.floor(mins / 60);
    const remainingMins = mins % 60;
    return `${hrs}h ${remainingMins}m`;
  };

  // Checklist Effectiveness
  let totalChecklistItems = 0;
  let completedChecklistItems = 0;
  tickets.forEach(t => {
    const list = t.metadata?.checklist || [];
    totalChecklistItems += list.length;
    completedChecklistItems += list.filter((item: any) => item.resolved).length;
  });
  const checklistEffectiveness = totalChecklistItems > 0 ? Math.round((completedChecklistItems / totalChecklistItems) * 100) : 100;

  // 3. 80/20 Problem analysis
  const problemCounts = new Map<string, number>();
  tickets.forEach(t => {
    const desc = t.problem_description || 'Não informado / Sem descrição';
    problemCounts.set(desc, (problemCounts.get(desc) || 0) + 1);
  });
  const sortedProblems = Array.from(problemCounts.entries())
    .map(([desc, count]) => ({ desc, count, percentage: Math.round((count / (totalTickets || 1)) * 100) }))
    .sort((a, b) => b.count - a.count);

  // 4. Angry / Unsatisfied Customers detection
  const angryKeywords = ['irritado', 'insatisfeito', 'demora', 'reclamar', 'péssimo', 'ruim', 'urgente', 'esperando', 'atrasado', 'bravo', 'nervoso', 'queixa', 'reclamou', 'estornar', 'cancelamento', 'cancelar'];
  const unsatisfiedTickets = tickets.filter(t => {
    const text = `${t.problem_description || ''} ${t.metadata?.summary || ''} ${t.resolution_summary || ''}`.toLowerCase();
    return angryKeywords.some(kw => text.includes(kw));
  }).map(t => {
    const text = `${t.problem_description || ''} ${t.metadata?.summary || ''} ${t.resolution_summary || ''}`.toLowerCase();
    const matchedKeyword = angryKeywords.find(kw => text.includes(kw)) || 'insatisfeito';
    return {
      ...t,
      reason: matchedKeyword.toUpperCase()
    };
  });

  // 5. Operator Performance Table
  const operatorStats = new Map<string, { count: number, totalMins: number, totalChecklist: number, completedChecklist: number }>();
  tickets.forEach(t => {
    const op = t.operatorName || 'Desconhecido';
    const start = new Date(t.opened_at);
    const end = t.closed_at ? new Date(t.closed_at) : new Date();
    const mins = (end.getTime() - start.getTime()) / 60000;
    const list = t.metadata?.checklist || [];
    
    const current = operatorStats.get(op) || { count: 0, totalMins: 0, totalChecklist: 0, completedChecklist: 0 };
    current.count += 1;
    current.totalMins += mins;
    current.totalChecklist += list.length;
    current.completedChecklist += list.filter((item: any) => item.resolved).length;
    operatorStats.set(op, current);
  });
  const operatorsList = Array.from(operatorStats.entries()).map(([name, data]) => {
    const avgOpMins = Math.round(data.totalMins / data.count);
    const opEffectiveness = data.totalChecklist > 0 ? Math.round((data.completedChecklist / data.totalChecklist) * 100) : 100;
    return {
      name,
      count: data.count,
      avgMins: avgOpMins,
      effectiveness: opEffectiveness
    };
  }).sort((a, b) => b.count - a.count);

  if (totalTickets === 0) {
    return (
      <div className="flex-grow flex items-center justify-center flex-col gap-2 text-gray-400 py-20 bg-slate-50/50 dark:bg-black/10 rounded-[24px]">
        <Activity size={24} className="animate-pulse" />
        <span className="text-xs font-bold">Sem dados suficientes para gerar insights analíticos</span>
      </div>
    );
  }

  return (
    <div className="flex-grow md:overflow-y-auto custom-scrollbar pr-1 flex flex-col gap-4 text-left md:h-full pb-8">
      
      {/* 4 Cards Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 shrink-0">
        
        {/* Card 1: Produtividade */}
        <div className="bg-white dark:bg-[#111b21]/70 border border-slate-200/60 dark:border-white/5 rounded-3xl p-5 flex flex-col justify-between shadow-sm relative overflow-hidden group">
          <div className="flex justify-between items-start">
            <div className="flex flex-col">
              <span className="text-[10px] font-black uppercase text-slate-400 dark:text-slate-500 tracking-wider">Produtividade</span>
              <span className="text-2xl font-black text-slate-800 dark:text-white mt-1">{totalTickets}</span>
            </div>
            <div className="p-2 bg-emerald-500/10 rounded-xl text-emerald-600 dark:text-emerald-400">
              <Activity size={18} />
            </div>
          </div>
          <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-4 font-bold flex items-center gap-1.5">
            <span className="text-emerald-500 font-extrabold flex items-center">⚡ {avgMessages}</span> msgs médias por chamado
          </div>
        </div>
 
        {/* Card 2: Tempo de Resposta (MTTR) */}
        <div className="bg-white dark:bg-[#111b21]/70 border border-slate-200/60 dark:border-white/5 rounded-3xl p-5 flex flex-col justify-between shadow-sm relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="flex flex-col">
              <span className="text-[10px] font-black uppercase text-slate-400 dark:text-slate-500 tracking-wider">Tempo Médio (TMR)</span>
              <span className="text-2xl font-black text-slate-800 dark:text-white mt-1">{formatMins(avgDurationMins)}</span>
            </div>
            <div className="p-2 bg-sky-500/10 rounded-xl text-sky-600 dark:text-sky-400">
              <Clock size={18} />
            </div>
          </div>
          <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-4 font-bold flex items-center gap-1.5">
            <span className="text-sky-500 font-extrabold">✓ {checklistEffectiveness}%</span> de eficácia (checklist)
          </div>
        </div>
 
        {/* Card 3: Qualidade & Falhas */}
        <div className="bg-white dark:bg-[#111b21]/70 border border-slate-200/60 dark:border-white/5 rounded-3xl p-5 flex flex-col justify-between shadow-sm relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="flex flex-col">
              <span className="text-[10px] font-black uppercase text-slate-400 dark:text-slate-500 tracking-wider">Erros & Reaberturas</span>
              <span className="text-2xl font-black text-slate-800 dark:text-white mt-1">{reopenedCount}</span>
            </div>
            <div className="p-2 bg-amber-500/10 rounded-xl text-amber-600 dark:text-amber-400">
              <AlertTriangle size={18} />
            </div>
          </div>
          <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-4 font-bold flex items-center gap-1.5">
            <span className="text-rose-500 font-extrabold">⚠️ {aiFailureRate}%</span> taxa de falhas de processamento I.A.
          </div>
        </div>
 
        {/* Card 4: Sentimento do Cliente */}
        <div className="bg-white dark:bg-[#111b21]/70 border border-slate-200/60 dark:border-white/5 rounded-3xl p-5 flex flex-col justify-between shadow-sm relative overflow-hidden">
          <div className="flex justify-between items-start">
            <div className="flex flex-col">
              <span className="text-[10px] font-black uppercase text-slate-400 dark:text-slate-500 tracking-wider">Clientes Insatisfeitos</span>
              <span className="text-2xl font-black text-rose-600 mt-1">{unsatisfiedTickets.length}</span>
            </div>
            <div className="p-2 bg-rose-500/10 rounded-xl text-rose-600 dark:text-rose-400">
              {unsatisfiedTickets.length > 0 ? <Frown size={18} className="animate-bounce" /> : <Smile size={18} />}
            </div>
          </div>
          <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-4 font-bold flex items-center gap-1.5">
            {unsatisfiedTickets.length > 0 ? (
              <span className="text-rose-500 font-extrabold flex items-center gap-0.5 animate-pulse">⚠️ Alerta Máximo ativo</span>
            ) : (
              <span className="text-emerald-500 font-extrabold flex items-center gap-0.5">🟢 Satisfação sob controle</span>
            )}
          </div>
        </div>
 
      </div>
 
      {/* Main Analysis Body: Columns split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4.5 items-start">
        
        {/* Left: 80/20 problem analysis + Operator performance (8 cols) */}
        <div className="lg:col-span-8 flex flex-col gap-4">
          
          {/* Section: 80/20 Problem analysis */}
          <div className="bg-white dark:bg-[#111b21]/70 border border-slate-200/60 dark:border-white/5 rounded-3xl p-5 flex flex-col gap-4 shadow-sm">
            <div className="flex items-center gap-2">
              <TrendingUp size={16} className="text-emerald-500" />
              <div className="flex flex-col">
                <span className="text-[11px] uppercase font-black text-slate-400 dark:text-slate-500 tracking-wider">Análise Pareto (Regra 80/20)</span>
                <span className="text-[9.5px] font-bold text-slate-500 dark:text-slate-400">As causas recorrentes mais comuns no período selecionado</span>
              </div>
            </div>
 
            <div className="flex flex-col gap-3">
              {sortedProblems.slice(0, 4).map((p, idx) => (
                <div key={idx} className="flex flex-col gap-1.5">
                  <div className="flex justify-between items-center text-xs font-semibold">
                    <span className="text-slate-700 dark:text-slate-300 truncate max-w-[80%] pr-2 font-semibold">
                      {idx + 1}. {p.desc}
                    </span>
                    <span className="text-[10.5px] font-bold text-slate-800 dark:text-white shrink-0 bg-slate-100 dark:bg-white/5 px-2 py-0.5 rounded-lg">
                      {p.count} ({p.percentage}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-100 dark:bg-white/5 rounded-full overflow-hidden">
                    <div 
                      className={cn(
                        "h-full rounded-full transition-all duration-500",
                        idx === 0 
                          ? "bg-gradient-to-r from-emerald-500 to-teal-500" 
                          : idx === 1 
                            ? "bg-gradient-to-r from-teal-500 to-cyan-500" 
                            : idx === 2 
                              ? "bg-gradient-to-r from-sky-500 to-blue-500" 
                              : "bg-gradient-to-r from-violet-500 to-purple-500"
                      )} 
                      style={{ width: `${p.percentage}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
 
          {/* Section: Operator Desempenho */}
          <div className="bg-white dark:bg-[#111b21]/70 border border-slate-200/60 dark:border-white/5 rounded-3xl p-5 flex flex-col gap-3 shadow-sm">
            <div className="flex items-center gap-2 mb-1.5">
              <Users size={16} className="text-sky-500" />
              <div className="flex flex-col">
                <span className="text-[11px] uppercase font-black text-slate-400 dark:text-slate-500 tracking-wider">Desempenho por Atendente</span>
                <span className="text-[9.5px] font-bold text-slate-500 dark:text-slate-400">Métricas individuais de atendimento do time de suporte</span>
              </div>
            </div>
 
            <div className="overflow-x-auto w-full">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-white/10 text-slate-400 dark:text-slate-500 font-extrabold text-[9px] uppercase tracking-wider">
                    <th className="pb-2.5">Atendente</th>
                    <th className="pb-2.5 text-center">Resolvidos</th>
                    <th className="pb-2.5 text-center">TMR (MTTR)</th>
                    <th className="pb-2.5 text-right">Eficácia Checklist</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/5 text-slate-700 dark:text-slate-350 font-semibold">
                  {operatorsList.map((op, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/50 dark:hover:bg-white/[0.01]">
                      <td className="py-2.5 font-bold text-slate-800 dark:text-[#e9edef]">{op.name}</td>
                      <td className="py-2.5 text-center">{op.count}</td>
                      <td className="py-2.5 text-center font-mono">{formatMins(op.avgMins)}</td>
                      <td className="py-2.5 text-right">
                        <span className={cn(
                          "px-2 py-0.5 rounded-lg text-[9.5px] font-black",
                          op.effectiveness >= 80 
                            ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-450" 
                            : op.effectiveness >= 50
                              ? "bg-sky-500/10 text-sky-600 dark:text-sky-400"
                              : "bg-rose-500/10 text-rose-600 dark:text-rose-400"
                        )}>
                          {op.effectiveness}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
 
        </div>
 
        {/* Right: Critical alerts & Sentiment reports (4 cols) */}
        <div className="lg:col-span-4 flex flex-col gap-4">
          
          {/* Clientes em Alerta de Insatisfação */}
          <div className="bg-white dark:bg-[#111b21]/70 border border-slate-200/60 dark:border-white/5 rounded-3xl p-5 flex flex-col gap-3 min-h-[385px] overflow-hidden shadow-sm">
            <div className="flex items-center gap-2 mb-1 shrink-0">
              <Frown size={16} className="text-rose-500 animate-pulse" />
              <div className="flex flex-col">
                <span className="text-[11px] uppercase font-black text-slate-400 dark:text-slate-500 tracking-wider">Atenção Máxima (I.A. Alerts)</span>
                <span className="text-[9.5px] font-bold text-slate-500 dark:text-slate-400">Casos com sinais de insatisfação detectados</span>
              </div>
            </div>
 
            <div className="flex-1 overflow-y-auto custom-scrollbar flex flex-col gap-2.5 pr-0.5">
              {unsatisfiedTickets.length > 0 ? (
                unsatisfiedTickets.map((t, idx) => (
                  <div key={idx} className="p-3 bg-rose-500/5 hover:bg-rose-500/10 border border-rose-500/10 rounded-2xl flex flex-col gap-1.5 transition-all">
                    <div className="flex justify-between items-center">
                      <span className="text-[11px] font-black text-slate-800 dark:text-white truncate max-w-[65%]">
                        {t.contactName}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-700 dark:text-rose-400 text-[8px] font-black tracking-wide shrink-0">
                        {t.reason}
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-600 dark:text-slate-300 leading-normal line-clamp-2 italic">
                      "{t.problem_description || 'Sem descrição cadastrada'}"
                    </p>
                    <div className="flex justify-between items-center text-[8.5px] font-black text-slate-400 dark:text-slate-500 border-t border-rose-500/10 pt-1.5 mt-0.5">
                      <span>👤 {t.operatorName}</span>
                      <span>⏱️ {formatMins(Math.round(((new Date(t.closed_at).getTime() - new Date(t.opened_at).getTime()) / 60000)))}</span>
                    </div>
                  </div>
                ))
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center text-center p-8 text-slate-400 dark:text-slate-500 border border-dashed border-slate-200 dark:border-white/10 rounded-2xl gap-1.5">
                  <Smile size={24} className="text-emerald-500/60" />
                  <span className="text-[10px] font-bold">Nenhum cliente insatisfeito detectado</span>
                </div>
              )}
            </div>
          </div>
 
        </div>
      </div>
    </div>
  );
}

interface ClosedTicketsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ClosedTicketsModal({ isOpen, onClose }: ClosedTicketsModalProps) {
  const tenantInfo = useChatStore(state => state.tenantInfo);
  const storeContacts = useChatStore(state => state.contacts);
  const connectedInstanceName = useChatStore(state => state.connectedInstanceName);
  const [tickets, setTickets] = useState<any[]>([]);
  const [instances, setInstances] = useState<any[]>([]);
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>(() => {
    return localStorage.getItem('closed_tickets_selected_instance_id') || 'all';
  });
  const [loading, setLoading] = useState(false);
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [search, setSearch] = useState(() => {
    return localStorage.getItem('closed_tickets_search') || '';
  });
  const [dateFilter, setDateFilter] = useState(() => {
    return localStorage.getItem('closed_tickets_date_filter') || 'today';
  }); // all, today, yesterday, week, month
  const [selectedDate, setSelectedDate] = useState<Date>(() => {
    const savedDate = localStorage.getItem('closed_tickets_selected_date');
    if (savedDate) {
      const d = new Date(savedDate);
      if (!isNaN(d.getTime())) return d;
    }
    return new Date();
  });
  const [selectedTicket, setSelectedTicket] = useState<any | null>(null);
  const [activeKanbanTab, setActiveKanbanTab] = useState<'rapido' | 'medio' | 'complexo'>('rapido');
  const [activeView, setActiveView] = useState<'kanban' | 'dashboard'>(() => {
    return (localStorage.getItem('closed_tickets_active_view') as 'kanban' | 'dashboard') || 'kanban';
  });
  const [showTicketMenu, setShowTicketMenu] = useState(false);
  const [reanalyzingId, setReanalyzingId] = useState<number | null>(null);

  useEffect(() => {
    setShowTicketMenu(false);
  }, [selectedTicket?.id]);

  const daysList = useMemo(() => {
    const list = [];
    const today = new Date();
    for (let i = -6; i <= 0; i++) {
      const d = new Date();
      d.setDate(today.getDate() + i);
      list.push(d);
    }
    return list;
  }, []);

  const formatTimeSafe = (dateStr: any) => {
    if (!dateStr) return 'N/A';
    const d = new Date(dateStr);
    return isNaN(d.getTime()) ? 'N/A' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const formatOvernightTime = (dateStr: any, comparisonDateStr?: any) => {
    if (!dateStr) return 'N/A';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return 'N/A';

    if (comparisonDateStr) {
      const dOther = new Date(comparisonDateStr);
      if (!isNaN(dOther.getTime()) && d.toDateString() !== dOther.toDateString()) {
        const dayMonth = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
        const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        return `${dayMonth} ${time}`;
      }
    }
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const formatDateSafe = (dateStr: any) => {
    if (!dateStr) return 'N/A';
    const d = new Date(dateStr);
    return isNaN(d.getTime()) ? 'N/A' : `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  };

  const handleReanalyzeTicket = async (ticket: any) => {
    if (!ticket || reanalyzingId) return;
    setReanalyzingId(ticket.id);
    try {
      const { supabase } = await import('../services/supabase');
      const { geminiService } = await import('../services/geminiService');

      // 1. Fetch conversation id
      const { data: convData } = await supabase
        .from('conversations')
        .select('id')
        .eq('contact_id', ticket.contact_id)
        .maybeSingle();

      if (!convData?.id) {
        throw new Error('Conversa correspondente não encontrada para buscar histórico.');
      }

      // 2. Fetch messages within ticket lifetime including media metadata and transcriptions
      const { data: ticketMsgs } = await supabase
        .from('messages')
        .select('id, text_content, sender_type, timestamp, transcription, message_type, media_url')
        .eq('conversation_id', convData.id)
        .gte('timestamp', ticket.opened_at)
        .lte('timestamp', ticket.closed_at)
        .order('timestamp', { ascending: true });

      // Transcrever áudios pendentes assincronamente
      const processedMsgs = [];
      for (const m of (ticketMsgs || [])) {
        let text = (m.text_content || '').trim();
        const isAudio = m.message_type === 'audio' || text === '🎵 Áudio';

        if (isAudio) {
          if (m.transcription) {
            text = `🎵 Áudio (Transcrito): "${m.transcription}"`;
          } else if (m.media_url) {
            try {
              const transcribedText = await geminiService.transcribeAudio(m.media_url);
              // Salvar no Supabase
              await supabase
                .from('messages')
                .update({ transcription: transcribedText })
                .eq('id', m.id);

              text = `🎵 Áudio (Transcrito): "${transcribedText}"`;
            } catch (audioErr) {
              console.error("Erro ao transcrever áudio na reanálise:", audioErr);
              text = `🎵 Áudio (Falha ao transcrever)`;
            }
          } else {
            text = `🎵 Áudio (Mídia indisponível)`;
          }
        }

        let isHuman = m.sender_type === 'human';
        if (!isHuman && text) {
          const matchAsterisk = text.match(/^\*([^*:\n]+):\*/);
          if (matchAsterisk) {
            isHuman = true;
          }
        }

        processedMsgs.push({
          sender: isHuman ? 'human' : 'client',
          text: text,
          timestamp: new Date(m.timestamp).toLocaleString('pt-BR')
        });
      }

      // 3. Generate analysis
      const result = await geminiService.generateTicketAnalysis({
        opened_at: new Date(ticket.opened_at).toLocaleString('pt-BR'),
        closed_at: new Date(ticket.closed_at).toLocaleString('pt-BR'),
        operators: ticket.metadata?.operators || [],
        closed_by: ticket.metadata?.closed_by || 'Atendente',
        messages: processedMsgs
      });

      const finalStats = { 
        ...(ticket.metadata || {}), 
        summary: result.summary || '', 
        checklist: result.problems_checklist || [],
        sentiment: result.sentiment || 'Neutro',
        root_cause: result.root_cause || undefined,
        improvement_suggestions: result.improvement_suggestions || [],
        key_learnings: result.key_learnings || [],
        error_log: result.error_log || null
      };

      // 4. Update row
      const { error: updateErr } = await supabase
        .from('chat_tickets')
        .update({ 
          problem_description: result.problem_description || "Sem descrição",
          resolution_summary: result.resolution_summary || "Sem detalhes",
          metadata: finalStats
        })
        .eq('id', ticket.id);

      if (updateErr) throw updateErr;

      // 5. Update state
      const updatedLocalTicket = {
        ...ticket,
        problem_description: result.problem_description || "Sem descrição",
        resolution_summary: result.resolution_summary || "Sem detalhes",
        metadata: finalStats
      };

      setSelectedTicket(updatedLocalTicket);
      await fetchClosedTickets();
    } catch (err: any) {
      console.error('Erro na reanálise do ticket:', err);
      alert('Erro ao reanalisar ticket: ' + (err?.message || String(err)));
    } finally {
      setReanalyzingId(null);
    }
  };

  const fetchInstances = async () => {
    try {
      const { supabase } = await import('../services/supabase');
      const tenantId = tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      if (!tenantId) return;

      const { data, error } = await supabase
        .from('whatsapp_instances')
        .select('id, display_name')
        .eq('tenant_id', tenantId)
        .order('display_name', { ascending: true });

      if (error) throw error;
      if (data) {
        let finalData = data;
        const userEmail = sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email') || '';
        const isRonaldo = userEmail.toLowerCase() === 'ronaldo.xpointsolucoes@gmail.com';
        if (!isRonaldo) {
          finalData = data.filter(d => d.id !== '5c78d358-d449-41c4-b396-a04ab20a39e4' && !d.display_name?.toLowerCase().includes('ronaldo'));
          
          const allowedStr = sessionStorage.getItem('allowed_instances') || localStorage.getItem('allowed_instances') || null;
          const currentUserRole = sessionStorage.getItem('current_user_role') || localStorage.getItem('current_user_role') || null;
          if (allowedStr) {
            try {
              const allowed = JSON.parse(allowedStr);
              if (Array.isArray(allowed) && allowed.length > 0) {
                finalData = finalData.filter(d => allowed.includes(d.id));
              } else if (currentUserRole === 'agent' || currentUserRole === 'Agente') {
                finalData = [];
              }
            } catch(e) {
              if (currentUserRole === 'agent' || currentUserRole === 'Agente') finalData = [];
            }
          } else if (currentUserRole === 'agent' || currentUserRole === 'Agente') {
            finalData = [];
          }
        }
        setInstances(finalData);

        // Preservar a caixa/instância selecionada salva pelo usuário no localStorage se for válida
        const savedInstanceId = localStorage.getItem('closed_tickets_selected_instance_id');
        if (savedInstanceId && (savedInstanceId === 'all' || finalData.some((i: any) => i.id === savedInstanceId))) {
          setSelectedInstanceId(savedInstanceId);
        } else {
          // Pre-selecionar por padrão a caixa/empresa ativa no topo da aplicação apenas se não houver um filtro salvo
          const activeFilter = useChatStore.getState().activeChannelFilter || localStorage.getItem('activeChannelFilter');
          const connName = useChatStore.getState().connectedInstanceName;
          
          let targetInstId: string | null = null;
          if (activeFilter && activeFilter !== 'all') {
            const matched = finalData.find((i: any) => i.id === activeFilter || i.display_name === activeFilter);
            if (matched) targetInstId = matched.id;
          }
          if (!targetInstId && connName) {
            const matchedConn = finalData.find((i: any) => i.id === connName || i.display_name === connName);
            if (matchedConn) targetInstId = matchedConn.id;
          }

          if (targetInstId) {
            setSelectedInstanceId(targetInstId);
            localStorage.setItem('closed_tickets_selected_instance_id', targetInstId);
          } else if (selectedInstanceId !== 'all' && !finalData.some((i: any) => i.id === selectedInstanceId)) {
            if (finalData.length > 0) {
              setSelectedInstanceId(finalData[0].id);
              localStorage.setItem('closed_tickets_selected_instance_id', finalData[0].id);
            } else {
              setSelectedInstanceId('all');
              localStorage.setItem('closed_tickets_selected_instance_id', 'all');
            }
          }
        }
      }
    } catch (err) {
      console.error('Erro ao buscar caixas de entrada:', err);
    }
  };

  const fetchClosedTickets = async () => {
    setLoading(true);
    try {
      const { supabase } = await import('../services/supabase');
      const tenantId = tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');

      // Helper para buscar em lotes seguros e evitar URLs excessivamente longas (HTTP 414 / URI too large)
      const fetchInBatches = async (table: string, ids: string[], selectCols: string, idCol = 'id', batchSize = 50) => {
        const results: any[] = [];
        for (let i = 0; i < ids.length; i += batchSize) {
          const chunk = ids.slice(i, i + batchSize);
          if (chunk.length === 0) continue;
          const { data } = await supabase
            .from(table)
            .select(selectCols)
            .in(idCol, chunk);
          if (Array.isArray(data)) results.push(...data);
        }
        return results;
      };

      const validateUuid = (uuid: any) => typeof uuid === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid);

      // 1. Calcular faixa de data precisa
      let startIso: string | null = null;
      let endIso: string | null = null;

      if (dateFilter === 'today') {
        const targetDate = new Date(selectedDate || new Date());
        const startOfDay = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 0, 0, 0, 0);
        const endOfDay = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 23, 59, 59, 999);
        startIso = startOfDay.toISOString();
        endIso = endOfDay.toISOString();
      } else if (dateFilter === 'yesterday') {
        const yesterday = new Date(selectedDate || new Date());
        yesterday.setDate(yesterday.getDate() - 1);
        const startOfDay = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate(), 0, 0, 0, 0);
        const endOfDay = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate(), 23, 59, 59, 999);
        startIso = startOfDay.toISOString();
        endIso = endOfDay.toISOString();
      } else if (dateFilter === 'week') {
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
        const startOfDay = new Date(sevenDaysAgo.getFullYear(), sevenDaysAgo.getMonth(), sevenDaysAgo.getDate(), 0, 0, 0, 0);
        startIso = startOfDay.toISOString();
        endIso = new Date().toISOString();
      } else if (dateFilter === 'month') {
        const startOfMonth = new Date();
        startOfMonth.setDate(1);
        const startOfDay = new Date(startOfMonth.getFullYear(), startOfMonth.getMonth(), startOfMonth.getDate(), 0, 0, 0, 0);
        startIso = startOfDay.toISOString();
        endIso = new Date().toISOString();
      }

      // 2. Buscar tickets oficiais na tabela chat_tickets
      let resolvedQuery = supabase
        .from('chat_tickets')
        .select('*')
        .eq('status', 'resolved');

      if (tenantId) {
        resolvedQuery = resolvedQuery.eq('tenant_id', tenantId);
      }

      if (startIso && endIso) {
        resolvedQuery = resolvedQuery.gte('closed_at', startIso).lte('closed_at', endIso);
      } else if (startIso) {
        resolvedQuery = resolvedQuery.gte('closed_at', startIso);
      } else {
        resolvedQuery = resolvedQuery.order('closed_at', { ascending: false }).limit(200);
      }

      const { data: resolvedData, error: resolvedErr } = await resolvedQuery.order('closed_at', { ascending: false });
      if (resolvedErr) console.error('Erro na query de chat_tickets:', resolvedErr);

      const resolvedList: any[] = [...(resolvedData || [])];

      const existingConvIds = new Set(resolvedList.map(t => t.conversation_id).filter(Boolean));
      const existingTicketContactDateSet = new Set(
        resolvedList.map(t => {
          const dt = t.closed_at || t.opened_at;
          const dStr = dt ? dt.split('T')[0] : '';
          return `${t.contact_id}_${dStr}`;
        })
      );

      // 3. Buscar mensagens de resolução emitidas no chat pelo atendente ("✅ Resolvido por [Nome]")
      let msgQuery = supabase
        .from('messages')
        .select('id, conversation_id, text_content, timestamp, instance_id')
        .ilike('text_content', '%Resolvido por%')
        .order('timestamp', { ascending: false });

      if (tenantId) {
        msgQuery = msgQuery.eq('tenant_id', tenantId);
      }

      if (selectedInstanceId && selectedInstanceId !== 'all' && validateUuid(selectedInstanceId)) {
        msgQuery = msgQuery.eq('instance_id', selectedInstanceId);
      }

      if (startIso && endIso) {
        msgQuery = msgQuery.gte('timestamp', startIso).lte('timestamp', endIso).limit(400);
      } else if (startIso) {
        msgQuery = msgQuery.gte('timestamp', startIso).limit(400);
      } else {
        msgQuery = msgQuery.limit(200);
      }

      const { data: resolutionMsgs, error: resMsgErr } = await msgQuery;
      if (resMsgErr) console.warn('Erro na busca de mensagens resolvidas:', resMsgErr.message || resMsgErr);

      if (resolutionMsgs && resolutionMsgs.length > 0) {
        const newConvIds = Array.from(new Set(
          resolutionMsgs
            .map((m: any) => m.conversation_id)
            .filter((id: any) => id && validateUuid(id) && !existingConvIds.has(id))
        ));

        if (newConvIds.length > 0) {
          const convsData = await fetchInBatches(
            'conversations', 
            newConvIds as string[], 
            'id, contact_id, instance_id, last_message_at, updated_at, assigned_to'
          );
          const convsMap = new Map(convsData.map((c: any) => [c.id, c]));

          const latestMsgByConv = new Map<string, any>();
          resolutionMsgs.forEach((m: any) => {
            if (!latestMsgByConv.has(m.conversation_id)) {
              latestMsgByConv.set(m.conversation_id, m);
            }
          });

          latestMsgByConv.forEach((msg, convId) => {
            const conv = convsMap.get(convId);
            if (!conv || !conv.contact_id) return;

            const closed_at = msg.timestamp || conv.updated_at || new Date().toISOString();
            const dStr = closed_at.split('T')[0];
            const key = `${conv.contact_id}_${dStr}`;

            if (!existingTicketContactDateSet.has(key)) {
              existingTicketContactDateSet.add(key);

              let opName = 'Atendente';
              const match = (msg.text_content || '').match(/Resolvido por (.*?) dia/i);
              if (match && match[1]) opName = match[1].trim();

              resolvedList.push({
                id: `conv_${conv.id.substring(0, 8)}`,
                tenant_id: tenantId,
                contact_id: conv.contact_id,
                conversation_id: conv.id,
                status: 'resolved',
                opened_at: conv.last_message_at || closed_at,
                closed_at: closed_at,
                problem_description: 'Atendimento finalizado pelo atendente',
                resolution_summary: `Resolvido por ${opName}.`,
                operatorName: opName,
                metadata: { closed_by: opName, synthetic: true },
                instance_id: msg.instance_id || conv.instance_id || null
              });
            }
          });
        }
      }

      // 4. Buscar contatos vinculados em lotes seguros
      const contactIds = Array.from(
        new Set(
          resolvedList
            .map(t => t.contact_id)
            .filter(validateUuid)
        )
      );

      const contactsMap = new Map<string, any>();
      const companiesMap = new Map<string, any>();

      if (contactIds.length > 0) {
        const contactsData = await fetchInBatches(
          'contacts',
          contactIds,
          'id, name, custom_name, phone, profile_picture_url, exclude_reports, company_ids, fantasy_name, instance_id'
        );

        contactsData.forEach((c: any) => contactsMap.set(c.id, c));

        const allCompanyIds = Array.from(
          new Set(contactsData.flatMap((c: any) => c.company_ids || []).filter(validateUuid))
        );
        if (allCompanyIds.length > 0) {
          const compData = await fetchInBatches(
            'contacts',
            allCompanyIds as string[],
            'id, name, fantasy_name'
          );
          compData.forEach((comp: any) => companiesMap.set(comp.id, comp));
        }
      }

      // 5. Mapear operadores do tenant
      let tenantUsersData: any[] = [];
      if (tenantId) {
        const { data: uData } = await supabase
          .from('tenant_users')
          .select('id, full_name, email')
          .eq('tenant_id', tenantId);
        if (uData) tenantUsersData = uData;
      }

      // 6. Mapeamento final dos tickets
      const mapped = resolvedList.map(t => {
        const c = contactsMap.get(t.contact_id);
        if (c?.exclude_reports) return null;

        const contactName = c 
          ? (c.custom_name || c.name || c.phone || 'Cliente')
          : 'Cliente';
        
        let companyFantasyName = c?.fantasy_name || '';
        let companyName = c?.name || '';
        const profile_picture_url = c?.profile_picture_url || '';

        if (c?.company_ids && c.company_ids.length > 0) {
          const assocComp = companiesMap.get(c.company_ids[0]);
          if (assocComp) {
            companyFantasyName = assocComp.fantasy_name || assocComp.name || '';
            companyName = assocComp.name || '';
          }
        } else if (!companyFantasyName && companyName) {
          companyFantasyName = companyName;
        }

        let operatorName = t.operatorName || t.metadata?.closed_by || (t.metadata?.operators && t.metadata.operators[0]?.name);
        if (!operatorName && t.assigned_to) {
          const matchedUser = tenantUsersData.find(u => u.id === t.assigned_to);
          if (matchedUser) operatorName = matchedUser.full_name || matchedUser.email;
        }
        if (!operatorName) operatorName = 'Atendente';

        let opened_at = t.opened_at;
        let closed_at = t.closed_at || new Date().toISOString();

        if (opened_at && closed_at && new Date(opened_at).getTime() >= new Date(closed_at).getTime()) {
          if (t.created_at && new Date(t.created_at).getTime() < new Date(closed_at).getTime()) {
            opened_at = t.created_at;
          } else {
            opened_at = new Date(new Date(closed_at).getTime() - 60000).toISOString();
          }
        }

        const start = new Date(opened_at);
        const end = new Date(closed_at);
        const diffMs = Math.max(0, end.getTime() - start.getTime());
        const diffHrs = Math.floor(diffMs / 3600000);
        const diffMins = Math.floor((diffMs % 3600000) / 60000);
        const duration = diffHrs > 0 ? `${diffHrs}h ${diffMins}m` : `${diffMins} min`;

        return {
          ...t,
          opened_at,
          closed_at,
          contactName,
          companyFantasyName,
          companyName,
          profile_picture_url,
          exclude_reports: c?.exclude_reports || false,
          operatorName,
          duration,
          instance_id: t.instance_id || c?.instance_id || null
        };
      }).filter(Boolean);

      setTickets(mapped);
    } catch (err) {
      console.error('Erro ao buscar tickets fechados:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setSelectedTicket(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      fetchClosedTickets();
      fetchInstances();
    }
  }, [isOpen, tenantInfo?.id, selectedInstanceId, dateFilter, selectedDate]);

  // Sincronizar aba ativa do Kanban com a coluna correspondente ao ticket selecionado
  useEffect(() => {
    if (selectedTicket) {
      const start = new Date(selectedTicket.opened_at);
      const end = selectedTicket.closed_at ? new Date(selectedTicket.closed_at) : new Date();
      const diffMins = Math.floor((end.getTime() - start.getTime()) / 60000);
      if (diffMins < 15) {
        setActiveKanbanTab('rapido');
      } else if (diffMins <= 120) {
        setActiveKanbanTab('medio');
      } else {
        setActiveKanbanTab('complexo');
      }
    }
  }, [selectedTicket]);

  const filteredTickets = useMemo(() => {
    return tickets.filter(t => {
      const term = search.toLowerCase().trim();
      const cleanTerm = term.startsWith('#') ? term.substring(1) : term;
      const matchSearch = !term || 
        (t.id && String(t.id).includes(cleanTerm)) ||
        (t.contactName && t.contactName.toLowerCase().includes(term)) ||
        (t.companyFantasyName || '').toLowerCase().includes(term) ||
        (t.companyName || '').toLowerCase().includes(term) ||
        (t.operatorName || '').toLowerCase().includes(term) ||
        (t.problem_description || '').toLowerCase().includes(term) ||
        (t.metadata?.summary || '').toLowerCase().includes(term) ||
        (t.resolution_summary || '').toLowerCase().includes(term) ||
        (t.metadata?.operators || []).some((op: any) => op.name && op.name.toLowerCase().includes(term));

      if (!matchSearch) return false;

      if (selectedInstanceId !== 'all') {
        const ticketInstId = t.instance_id || null;
        if (ticketInstId && ticketInstId !== selectedInstanceId) return false;
      } else if (instances && instances.length > 0) {
        const allowedInstIds = new Set(instances.map(i => i.id));
        const ticketInstId = t.instance_id || null;
        if (ticketInstId && !allowedInstIds.has(ticketInstId)) return false;
      }

      if (dateFilter === 'all') return true;

      const rawDate = t.closed_at || t.opened_at || t.updated_at;
      if (!rawDate) return true;
      const closedDate = new Date(rawDate);
      if (isNaN(closedDate.getTime())) return true;

      if (dateFilter === 'today') {
        return closedDate.toDateString() === selectedDate.toDateString();
      }

      if (dateFilter === 'yesterday') {
        const y = new Date();
        y.setDate(y.getDate() - 1);
        return closedDate.toDateString() === y.toDateString() || closedDate.toDateString() === selectedDate.toDateString();
      }

      if (dateFilter === 'week') {
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
        sevenDaysAgo.setHours(0, 0, 0, 0);
        return closedDate.getTime() >= sevenDaysAgo.getTime();
      }

      if (dateFilter === 'month') {
        const startOfMonth = new Date();
        startOfMonth.setDate(1);
        startOfMonth.setHours(0, 0, 0, 0);
        return closedDate.getTime() >= startOfMonth.getTime();
      }

      return true;
    });
  }, [tickets, search, dateFilter, selectedDate, selectedInstanceId, instances]);

  const openContactsFiltered = useMemo(() => {
    const roleStr = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_role') || localStorage.getItem('current_user_role')) : null;
    const isGlobalAdmin = roleStr === 'owner' || roleStr === 'admin';
    
    let allowedInstances: string[] = [];
    if (!isGlobalAdmin) {
      const allowedStr = typeof window !== 'undefined' ? (sessionStorage.getItem('allowed_instances') || localStorage.getItem('allowed_instances')) : null;
      if (allowedStr) {
        try { allowedInstances = JSON.parse(allowedStr); } catch(e) {}
      }
    }

    return storeContacts.filter(c => {
      // 1) RBAC Enforcement
      if (!isGlobalAdmin) {
        const allowedStr = typeof window !== 'undefined' ? (sessionStorage.getItem('allowed_instances') || localStorage.getItem('allowed_instances')) : null;
        if (allowedStr) {
          if (allowedInstances.length === 0) return false;
          const effectiveInstId = c.instance_id || connectedInstanceName;
          if (effectiveInstId && !allowedInstances.includes(effectiveInstId)) {
            return false;
          }
        } else {
          return false;
        }
      }

      // 2) Filtro de Caixa/Instância Selecionada
      if (selectedInstanceId !== 'all') {
        const dbInstId = c.instance_id || connectedInstanceName;
        if (dbInstId !== selectedInstanceId) return false;
      } else if (instances && instances.length > 0) {
        const allowedInstIds = new Set(instances.map(i => i.id));
        const dbInstId = c.instance_id || connectedInstanceName;
        if (dbInstId && !allowedInstIds.has(dbInstId)) return false;
      }

      // 3) Não estar bloqueado
      if (c.is_blocked) return false;

      // 4) Não estar resolvido (Somente tickets ativos)
      if (c.conv_status === 'resolved' || c.conv_status === 'closed') return false;

      // 5) Não estar adiado ativo
      if (c.conv_status === 'snoozed' && c.snoozed_until) {
        const untilTimestamp = new Date(c.snoozed_until).getTime();
        if (untilTimestamp > Date.now()) return false;
      }

      // 6) Filtro de busca por texto
      const term = search.toLowerCase();
      if (term) {
        const matchText = (c.custom_name || '').toLowerCase().includes(term) ||
                          (c.name || '').toLowerCase().includes(term) ||
                          (c.phone || '').toLowerCase().includes(term);
        if (!matchText) return false;
      }

      return true;
    });
  }, [storeContacts, selectedInstanceId, search, connectedInstanceName]);

  // Agrupamento de tickets do mesmo cliente no mesmo dia para manter em um único cartão
  const groupedTickets = useMemo(() => {
    const groupsMap = new Map<string, any[]>();

    filteredTickets.forEach(t => {
      const rawDate = t.closed_at || t.opened_at;
      const dateObj = rawDate ? new Date(rawDate) : new Date();
      const dateKey = `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
      const groupKey = `${t.contact_id}_${dateKey}`;

      if (!groupsMap.has(groupKey)) {
        groupsMap.set(groupKey, []);
      }
      groupsMap.get(groupKey)!.push(t);
    });

    const mergedList: any[] = [];

    groupsMap.forEach((subTickets) => {
      subTickets.sort((a, b) => new Date(a.opened_at).getTime() - new Date(b.opened_at).getTime());

      if (subTickets.length === 1) {
        const t = { ...subTickets[0] };
        let start = new Date(t.opened_at);
        const end = t.closed_at ? new Date(t.closed_at) : new Date();

        // Sanitize legacy tickets with opened_at > 7 days prior to closed_at
        if (end.getTime() - start.getTime() > 7 * 24 * 60 * 60 * 1000) {
          start = new Date(end.getTime() - (2 * 3600 * 1000));
          t.opened_at = start.toISOString();
          const diffMs = Math.max(0, end.getTime() - start.getTime());
          const diffHrs = Math.floor(diffMs / 3600000);
          const diffMins = Math.floor((diffMs % 3600000) / 60000);
          t.duration = diffHrs > 0 ? `${diffHrs}h ${diffMins}m` : `${diffMins} min`;
        }

        let checklist = Array.isArray(t.metadata?.checklist) ? [...t.metadata.checklist] : [];
        if (checklist.length === 0 && t.problem_description && t.problem_description !== "Nenhum problema ou solicitação iniciada no atendimento.") {
          checklist = [{ text: t.problem_description, resolved: true, ticketId: t.id }];
        }

        mergedList.push({
          ...t,
          subTickets: [t],
          chamadosCount: 1,
          combinedChecklist: sanitizeChecklistItems(checklist),
          ticketIds: [t.id]
        });
      } else {
        const firstTicket = subTickets[0];
        const earliestStart = new Date(Math.min(...subTickets.map((st: any) => new Date(st.opened_at).getTime())));
        const latestEnd = new Date(Math.max(...subTickets.map((st: any) => new Date(st.closed_at || st.opened_at).getTime())));

        const diffMs = Math.max(0, latestEnd.getTime() - earliestStart.getTime());
        const diffHrs = Math.floor(diffMs / 3600000);
        const diffMins = Math.floor((diffMs % 3600000) / 60000);
        const duration = diffHrs > 0 ? `${diffHrs}h ${diffMins}m` : `${diffMins} min`;

        const ticketIds = subTickets.map((st: any) => st.id);

        const problemList = subTickets
          .map((st: any) => st.problem_description)
          .filter((p: string) => p && p !== "Nenhum problema ou solicitação iniciada no atendimento.");

        const combinedProblemDesc = problemList.length > 0
          ? problemList.join(' • ')
          : (firstTicket.problem_description || "Atendimento finalizado");

        const rawCombinedChecklist: any[] = [];
        const seenTexts = new Set<string>();

        subTickets.forEach((st: any) => {
          const list = Array.isArray(st.metadata?.checklist) ? st.metadata.checklist : [];
          if (list.length > 0) {
            list.forEach((item: any) => {
              const key = (item.text || '').toLowerCase().trim();
              if (key && !seenTexts.has(key)) {
                seenTexts.add(key);
                rawCombinedChecklist.push({ ...item, ticketId: st.id });
              }
            });
          } else if (st.problem_description && st.problem_description !== "Nenhum problema ou solicitação iniciada no atendimento.") {
            const key = st.problem_description.toLowerCase().trim();
            if (!seenTexts.has(key)) {
              seenTexts.add(key);
              rawCombinedChecklist.push({
                text: st.problem_description,
                resolved: true,
                ticketId: st.id
              });
            }
          }
        });

        const combinedChecklist = sanitizeChecklistItems(rawCombinedChecklist);

        const totalMessages = subTickets.reduce((acc: number, st: any) => acc + (st.metadata?.total_messages || 0), 0);

        const opsSet = new Set<string>();
        subTickets.forEach((st: any) => {
          if (st.operatorName) opsSet.add(st.operatorName);
          if (st.metadata?.closed_by) opsSet.add(st.metadata.closed_by);
          (st.metadata?.operators || []).forEach((op: any) => { if (op.name) opsSet.add(op.name); });
        });
        const operatorName = Array.from(opsSet).join(', ') || firstTicket.operatorName;

        const combinedSummaries = subTickets
          .map((st: any) => `• Chamado #${st.id}: ${st.metadata?.summary || st.problem_description || 'Atendimento concluído'}`)
          .join('\n\n');

        const combinedResolutions = subTickets
          .map((st: any) => `[Chamado #${st.id}]\n${st.resolution_summary || 'Resolvido pelo atendente.'}`)
          .join('\n\n');

        const hasAiError = subTickets.some((st: any) => 
          st.metadata?.error_log || 
          st.problem_description === "Erro no processamento do problema." || 
          st.metadata?.summary === "Erro ao gerar resumo da solução."
        );
        const firstErrorLog = subTickets.find((st: any) => st.metadata?.error_log)?.metadata?.error_log || null;

        mergedList.push({
          ...firstTicket,
          id: firstTicket.id,
          ticketIds,
          chamadosCount: subTickets.length,
          subTickets,
          opened_at: earliestStart.toISOString(),
          closed_at: latestEnd.toISOString(),
          duration,
          problem_description: combinedProblemDesc,
          resolution_summary: combinedResolutions,
          operatorName,
          combinedChecklist,
          metadata: {
            ...firstTicket.metadata,
            summary: combinedSummaries,
            checklist: combinedChecklist,
            total_messages: totalMessages,
            error_log: hasAiError ? (firstErrorLog || "Instabilidade ou falha no processamento de I.A.") : null
          }
        });
      }
    });

    return mergedList;
  }, [filteredTickets]);

  const stats = useMemo(() => {
    const closed = groupedTickets.length; // Quantidade real de cards/atendimentos fechados exibidos
    const open = openContactsFiltered.length;
    const total = closed + open;

    let healthyCount = 0;
    groupedTickets.forEach(t => {
      const hasAiError = t.metadata?.error_log || t.problem_description === "Erro no processamento do problema.";
      const checklist = t.metadata?.checklist || [];
      const allChecklistResolved = checklist.length === 0 || checklist.every((item: any) => item.resolved);
      
      if (!hasAiError && allChecklistResolved) {
        healthyCount++;
      }
    });

    const health = closed > 0 ? Math.round((healthyCount / closed) * 100) : 100;

    return { total, closed, open, health };
  }, [groupedTickets, openContactsFiltered]);

  const columns = useMemo(() => {
    const rapido: any[] = [];
    const medio: any[] = [];
    const complexo: any[] = [];

    groupedTickets.forEach(t => {
      const start = new Date(t.opened_at);
      const end = t.closed_at ? new Date(t.closed_at) : new Date();
      const diffMins = Math.floor((end.getTime() - start.getTime()) / 60000);

      if (diffMins < 15) {
        rapido.push(t);
      } else if (diffMins <= 120) {
        medio.push(t);
      } else {
        complexo.push(t);
      }
    });

    return [
      { 
        id: 'rapido', 
        title: '⚡ Rápido', 
        subtitle: '< 15 min', 
        tickets: rapido, 
        headerBg: 'bg-gradient-to-r from-amber-500/12 to-amber-500/[0.02] text-amber-700 dark:text-amber-400 border-amber-500/25 dark:border-amber-500/15', 
        colBorder: 'border-amber-500/20 dark:border-amber-500/10',
        badgeBg: 'bg-amber-500/10 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300 border border-amber-500/25 dark:border-amber-500/15',
        companyBadgeClass: 'text-amber-600 dark:text-amber-400 bg-amber-500/10 dark:bg-amber-500/15 border border-amber-500/20 dark:border-amber-500/10',
        cardHoverBorder: 'hover:border-amber-500/35 dark:hover:border-amber-500/25 hover:shadow-[0_8px_30px_rgba(245,158,11,0.08)]',
        cardLeftBorder: 'border-l-[3.5px] border-l-amber-500',
        avatarGradient: 'from-amber-400 to-orange-500'
      },
      { 
        id: 'medio', 
        title: '🕒 Médio', 
        subtitle: '15 min - 2h', 
        tickets: medio, 
        headerBg: 'bg-gradient-to-r from-sky-500/12 to-sky-500/[0.02] text-sky-700 dark:text-sky-400 border-sky-500/25 dark:border-sky-500/15', 
        colBorder: 'border-sky-500/20 dark:border-sky-500/10',
        badgeBg: 'bg-sky-500/10 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300 border border-sky-500/25 dark:border-sky-500/15',
        companyBadgeClass: 'text-sky-600 dark:text-sky-400 bg-sky-500/10 dark:bg-sky-500/15 border border-sky-500/20 dark:border-sky-500/10',
        cardHoverBorder: 'hover:border-sky-500/35 dark:hover:border-sky-500/25 hover:shadow-[0_8px_30px_rgba(14,165,233,0.08)]',
        cardLeftBorder: 'border-l-[3.5px] border-l-sky-500',
        avatarGradient: 'from-sky-400 to-blue-500'
      },
      { 
        id: 'complexo', 
        title: '🔥 Complexo', 
        subtitle: '> 2h', 
        tickets: complexo, 
        headerBg: 'bg-gradient-to-r from-rose-500/12 to-rose-500/[0.02] text-rose-700 dark:text-rose-400 border-rose-500/25 dark:border-rose-500/15', 
        colBorder: 'border-rose-500/20 dark:border-rose-500/10',
        badgeBg: 'bg-rose-500/10 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300 border border-rose-500/25 dark:border-rose-500/15',
        companyBadgeClass: 'text-rose-600 dark:text-[#f43f5e] bg-rose-500/10 dark:bg-rose-500/15 border border-rose-500/20 dark:border-rose-500/10',
        cardHoverBorder: 'hover:border-rose-500/35 dark:hover:border-rose-500/25 hover:shadow-[0_8px_30px_rgba(244,63,94,0.08)]',
        cardLeftBorder: 'border-l-[3.5px] border-l-rose-500',
        avatarGradient: 'from-rose-400 to-red-500'
      }
    ] as const;
  }, [groupedTickets]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center">
      <div className="absolute inset-0 bg-slate-900/60 dark:bg-black/85 backdrop-blur-md animate-in fade-in duration-300" onClick={onClose} />
      
      <div className="relative w-full h-full max-h-screen bg-slate-50 dark:bg-[#0c1317] border-none rounded-none shadow-none p-0 md:p-6 flex flex-col gap-4 animate-in fade-in duration-300 overflow-y-auto md:overflow-hidden text-left md:max-w-[1440px] md:h-[93dvh] md:max-h-[980px] md:rounded-[32px] md:border md:border-white/5 md:shadow-2xl">
        
        {/* Mobile Header & Filter Toggle Bar */}
        <div className="md:hidden sticky top-0 z-50 flex items-center justify-between px-5 py-4 bg-[#0c1317]/80 backdrop-blur-xl border-b border-white/5 shadow-sm shrink-0">
          <div className="flex flex-col text-left">
            <span className="text-xs font-black uppercase text-slate-800 dark:text-white">Tickets Fechados</span>
            <span className="text-[10px] text-slate-400 dark:text-slate-500 font-bold mt-0.5">
              {instances.find(i => i.id === selectedInstanceId)?.display_name || 'Todas as Caixas'} • {
                dateFilter === 'today' ? 'Hoje' :
                dateFilter === 'yesterday' ? 'Ontem' :
                dateFilter === 'week' ? 'Últimos 7 dias' :
                dateFilter === 'month' ? 'Mês Atual' : 'Todos'
              }
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowMobileFilters(!showMobileFilters)}
              className={cn(
                "px-3 py-1.5 rounded-xl text-[10px] font-black uppercase transition-all flex items-center gap-1.5 border cursor-pointer",
                showMobileFilters
                  ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400"
                  : "bg-slate-100 dark:bg-white/5 border-slate-200/40 dark:border-white/5 text-slate-600 dark:text-[#aebac1]"
              )}
            >
              <span>{showMobileFilters ? 'Ocultar Filtros' : 'Filtrar'}</span>
              <ChevronDown size={12} className={cn("transition-transform duration-200", showMobileFilters && "rotate-180")} />
            </button>
            <button onClick={onClose} className="p-1.5 rounded-full bg-slate-200/60 dark:bg-white/5 hover:bg-slate-350 dark:hover:bg-white/10 text-slate-500 dark:text-[#aebac1] transition-colors cursor-pointer shrink-0">
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Collapsible Header & Filter Panel Wrapper */}
        <div className={cn(
          "flex flex-col gap-4 shrink-0 transition-all duration-300 px-5 md:px-0",
          "md:flex", // Always flex on desktop
          showMobileFilters ? "flex animate-in slide-in-from-top-2 duration-200" : "hidden md:flex"
        )}>
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-200/60 dark:border-white/5 pb-3">
            <div className="flex items-center gap-3">
              <div className="p-3 bg-gradient-to-tr from-emerald-500 to-teal-500 rounded-2xl text-white shadow-md shadow-emerald-500/10 shrink-0">
                <FolderCheck size={20} />
              </div>
              <div className="flex flex-col text-left">
                <h3 className="text-base font-extrabold text-slate-800 dark:text-white uppercase tracking-wider flex items-center gap-1.5">
                  Tickets Fechados
                </h3>
                <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 mt-0.5">
                  Auditoria de atendimentos e base de conhecimento resolvida
                </p>
              </div>
            </div>
            
            {/* View switcher */}
            <div className="flex gap-1 bg-slate-200/60 dark:bg-[#182229]/40 p-1 rounded-xl border border-slate-200/40 dark:border-white/5 select-none shrink-0 h-[36px] items-center ml-auto mr-4 shadow-inner">
              <button
                onClick={() => {
                  setActiveView('kanban');
                  localStorage.setItem('closed_tickets_active_view', 'kanban');
                }}
                type="button"
                className={cn(
                  "px-3.5 py-1.5 rounded-lg text-[9.5px] font-black uppercase transition-all flex items-center gap-1.5 cursor-pointer",
                  activeView === 'kanban'
                    ? "bg-white dark:bg-white/10 shadow-sm text-emerald-600 dark:text-emerald-400 font-black"
                    : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                )}
              >
                <LayoutGrid size={13} />
                <span>Mosaico</span>
              </button>
              <button
                onClick={() => {
                  setActiveView('dashboard');
                  localStorage.setItem('closed_tickets_active_view', 'dashboard');
                }}
                type="button"
                className={cn(
                  "px-3.5 py-1.5 rounded-lg text-[9.5px] font-black uppercase transition-all flex items-center gap-1.5 cursor-pointer",
                  activeView === 'dashboard'
                    ? "bg-white dark:bg-white/10 shadow-sm text-emerald-600 dark:text-emerald-400 font-black"
                    : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                )}
              >
                <Sparkles size={13} />
                <span>Insights I.A.</span>
              </button>
            </div>

            <button onClick={onClose} className="hidden md:flex p-2 rounded-full bg-slate-200/60 dark:bg-white/5 hover:bg-slate-300 dark:hover:bg-white/10 text-slate-550 hover:text-slate-700 dark:hover:text-white transition-colors cursor-pointer shrink-0">
              <X size={16} />
            </button>
          </div>

          {/* Filters Panel */}
          <div className="flex flex-col md:flex-row gap-3 shrink-0">
            <div className="flex-1 relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500" size={14} />
              <input
                type="text"
                placeholder="Buscar por cliente, atendente, problema ou resumo..."
                value={search}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearch(val);
                  localStorage.setItem('closed_tickets_search', val);
                }}
                className="w-full text-xs pl-10 pr-4 py-2.5 bg-white dark:bg-[#182229]/40 border border-slate-200 dark:border-white/5 rounded-2xl focus:outline-none focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 font-semibold font-sans transition-all shadow-sm text-slate-800 dark:text-[#e9edef] placeholder-slate-400 dark:placeholder-slate-500"
              />
            </div>

            {/* Caixa de Entrada Selector */}
            <div className="relative min-w-[180px] shrink-0">
              <Inbox className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500" size={14} />
              <select
                value={selectedInstanceId}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedInstanceId(val);
                  localStorage.setItem('closed_tickets_selected_instance_id', val);
                }}
                className="w-full text-xs pl-10 pr-8 py-2.5 bg-white dark:bg-[#182229]/40 border border-slate-200 dark:border-white/5 rounded-2xl focus:outline-none focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 font-bold transition-all shadow-sm text-slate-800 dark:text-white appearance-none cursor-pointer"
              >
                <option value="all">📥 Todas as Caixas</option>
                {instances.map(inst => (
                  <option key={inst.id} value={inst.id}>
                    🟢 {inst.display_name || inst.name}
                  </option>
                ))}
              </select>
              <div className="absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400 dark:text-slate-500">
                <ChevronDown size={14} />
              </div>
            </div>
            
            <div className="flex gap-1 bg-slate-200/60 dark:bg-[#182229]/40 p-1 rounded-2xl border border-slate-200/40 dark:border-white/5 select-none shrink-0 h-[38px] items-center shadow-inner">
              {[
                { id: 'all', label: 'Todos' },
                { id: 'today', label: 'Hoje' },
                { id: 'yesterday', label: 'Ontem' },
                { id: 'week', label: 'Últimos 7 dias' },
                { id: 'month', label: 'Mês Atual' }
              ].map(btn => (
                <button
                  key={btn.id}
                  onClick={() => {
                    let d = selectedDate;
                    if (btn.id === 'yesterday') {
                      d = new Date();
                      d.setDate(d.getDate() - 1);
                      setSelectedDate(d);
                      localStorage.setItem('closed_tickets_selected_date', d.toISOString());
                    } else if (btn.id === 'today') {
                      d = new Date();
                      setSelectedDate(d);
                      localStorage.setItem('closed_tickets_selected_date', d.toISOString());
                    }
                    setDateFilter(btn.id);
                    localStorage.setItem('closed_tickets_date_filter', btn.id);
                  }}
                  type="button"
                  className={cn(
                    "px-4 py-1.5 rounded-xl text-[10.5px] font-extrabold transition-all cursor-pointer",
                    dateFilter === btn.id 
                      ? "bg-white dark:bg-white/10 shadow-sm text-emerald-600 dark:text-emerald-400 font-extrabold" 
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                  )}
                >
                  {btn.label}
                </button>
              ))}
            </div>

            {/* Weekly Day Selector */}
            <div className="flex justify-center items-center gap-1 bg-slate-200/60 dark:bg-[#182229]/40 p-1 rounded-2xl border border-slate-200/40 dark:border-white/5 select-none overflow-x-auto shrink-0 custom-scrollbar h-[38px] w-full md:w-auto">
              {daysList.map((day, idx) => {
                const isToday = day.toDateString() === new Date().toDateString();
                const yesterday = new Date();
                yesterday.setDate(yesterday.getDate() - 1);
                const isYesterday = day.toDateString() === yesterday.toDateString();
                const isSelected = (dateFilter === 'today' || dateFilter === 'yesterday') && day.toDateString() === selectedDate.toDateString();
                const weekdayLabel = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'][day.getDay()];
                const dayOfMonth = day.getDate();
                
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setSelectedDate(day);
                      localStorage.setItem('closed_tickets_selected_date', day.toISOString());
                      if (isToday) {
                        setDateFilter('today');
                        localStorage.setItem('closed_tickets_date_filter', 'today');
                      } else if (isYesterday) {
                        setDateFilter('yesterday');
                        localStorage.setItem('closed_tickets_date_filter', 'yesterday');
                      } else {
                        setDateFilter('today');
                        localStorage.setItem('closed_tickets_date_filter', 'today');
                      }
                    }}
                    className={cn(
                      "flex flex-col items-center justify-center py-0.5 w-8 h-[28px] rounded-xl transition-all duration-200 shrink-0 cursor-pointer border",
                      isSelected
                        ? "bg-gradient-to-tr from-emerald-500 to-teal-500 text-white font-extrabold shadow-md shadow-emerald-500/25 border-emerald-500"
                        : isToday
                          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold border-emerald-500/20 hover:bg-emerald-500/20"
                          : "bg-slate-100 dark:bg-[#202c33]/30 text-slate-600 dark:text-[#aebac1] hover:bg-slate-200 dark:hover:bg-white/5 border-slate-200/40 dark:border-white/5"
                    )}
                  >
                    <span className="text-[7px] uppercase tracking-wider opacity-60 font-black leading-none">{weekdayLabel}</span>
                    <span className="text-[9.5px] font-black leading-none mt-0.5">{dayOfMonth}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Top Metrics Row */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5 shrink-0 px-5 md:px-0">
          {/* Total */}
          <div className="bg-gradient-to-br from-white/90 to-slate-100/80 dark:from-[#182229]/80 dark:to-[#111b21]/90 backdrop-blur-xl border border-slate-200/80 dark:border-white/10 rounded-2xl p-3.5 flex items-center justify-between shadow-sm hover:shadow-md dark:shadow-[0_8px_30px_rgba(0,0,0,0.2)] hover:border-indigo-500/40 transition-all duration-300 group relative overflow-hidden animate-in fade-in">
            <div className="flex flex-col text-left z-10">
              <span className="text-[9.5px] font-black uppercase text-slate-400 dark:text-slate-400 tracking-wider">Total Geral</span>
              <span className="text-2xl font-black text-slate-800 dark:text-white mt-0.5 tracking-tight">{stats.total}</span>
            </div>
            <div className="p-2.5 bg-indigo-500/10 dark:bg-indigo-500/15 border border-indigo-500/20 rounded-xl text-indigo-600 dark:text-indigo-400 shrink-0 group-hover:scale-110 group-hover:rotate-3 transition-transform shadow-inner z-10">
              <FolderCheck size={18} />
            </div>
            <div className="absolute -right-4 -bottom-4 w-16 h-16 bg-indigo-500/10 rounded-full blur-xl pointer-events-none group-hover:bg-indigo-500/20 transition-all" />
          </div>

          {/* Fechados */}
          <div className="bg-gradient-to-br from-white/90 to-slate-100/80 dark:from-[#182229]/80 dark:to-[#111b21]/90 backdrop-blur-xl border border-slate-200/80 dark:border-white/10 rounded-2xl p-3.5 flex items-center justify-between shadow-sm hover:shadow-md dark:shadow-[0_8px_30px_rgba(0,0,0,0.2)] hover:border-emerald-500/40 transition-all duration-300 group relative overflow-hidden animate-in fade-in">
            <div className="flex flex-col text-left z-10">
              <span className="text-[9.5px] font-black uppercase text-slate-400 dark:text-slate-400 tracking-wider">Fechados</span>
              <span className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-0.5 tracking-tight">{stats.closed}</span>
            </div>
            <div className="p-2.5 bg-emerald-500/10 dark:bg-emerald-500/15 border border-emerald-500/20 rounded-xl text-emerald-600 dark:text-emerald-400 shrink-0 group-hover:scale-110 group-hover:rotate-3 transition-transform shadow-inner z-10">
              <CheckCircle2 size={18} />
            </div>
            <div className="absolute -right-4 -bottom-4 w-16 h-16 bg-emerald-500/10 rounded-full blur-xl pointer-events-none group-hover:bg-emerald-500/20 transition-all" />
          </div>

          {/* Abertos */}
          <div className="bg-gradient-to-br from-white/90 to-slate-100/80 dark:from-[#182229]/80 dark:to-[#111b21]/90 backdrop-blur-xl border border-slate-200/80 dark:border-white/10 rounded-2xl p-3.5 flex items-center justify-between shadow-sm hover:shadow-md dark:shadow-[0_8px_30px_rgba(0,0,0,0.2)] hover:border-sky-500/40 transition-all duration-300 group relative overflow-hidden animate-in fade-in">
            <div className="flex flex-col text-left z-10">
              <span className="text-[9.5px] font-black uppercase text-slate-400 dark:text-slate-400 tracking-wider">Em Aberto</span>
              <span className="text-2xl font-black text-sky-500 dark:text-sky-400 mt-0.5 tracking-tight">{stats.open}</span>
            </div>
            <div className="p-2.5 bg-sky-500/10 dark:bg-sky-500/15 border border-sky-500/20 rounded-xl text-sky-500 dark:text-sky-400 shrink-0 group-hover:scale-110 group-hover:rotate-3 transition-transform shadow-inner z-10">
              <Clock size={18} />
            </div>
            <div className="absolute -right-4 -bottom-4 w-16 h-16 bg-sky-500/10 rounded-full blur-xl pointer-events-none group-hover:bg-sky-500/20 transition-all" />
          </div>

          {/* Saúde do Suporte */}
          <div className="bg-gradient-to-br from-white/90 to-slate-100/80 dark:from-[#182229]/80 dark:to-[#111b21]/90 backdrop-blur-xl border border-slate-200/80 dark:border-white/10 rounded-2xl p-3.5 flex items-center justify-between shadow-sm hover:shadow-md dark:shadow-[0_8px_30px_rgba(0,0,0,0.2)] hover:border-emerald-500/40 transition-all duration-300 group relative overflow-hidden animate-in fade-in">
            <div className="flex flex-col text-left z-10">
              <span className="text-[9.5px] font-black uppercase text-slate-400 dark:text-slate-400 tracking-wider">Saúde do Suporte</span>
              <span className={cn(
                "text-2xl font-black mt-0.5 tracking-tight",
                stats.health >= 85 
                  ? "text-emerald-600 dark:text-emerald-400" 
                  : stats.health >= 60 
                    ? "text-amber-500" 
                    : "text-rose-500"
              )}>{stats.health}%</span>
            </div>
            <div className={cn(
              "p-2.5 rounded-xl shrink-0 border group-hover:scale-110 group-hover:rotate-3 transition-transform shadow-inner z-10",
              stats.health >= 85 
                ? "bg-emerald-500/10 dark:bg-emerald-500/15 border-emerald-500/20 text-emerald-600 dark:text-emerald-400" 
                : stats.health >= 60 
                  ? "bg-amber-500/10 dark:bg-amber-500/15 border-amber-500/20 text-amber-500" 
                  : "bg-rose-500/10 dark:bg-rose-500/15 border-rose-500/20 text-rose-500"
            )}>
              <Activity size={18} className={cn(stats.health < 85 && "animate-pulse")} />
            </div>
            <div className="absolute -right-4 -bottom-4 w-16 h-16 bg-emerald-500/10 rounded-full blur-xl pointer-events-none group-hover:bg-emerald-500/20 transition-all" />
          </div>
        </div>

        {/* Kanban Tab Selector for Mobile / Tablet */}
        {activeView === 'kanban' && (
          <div className="mx-5 md:mx-0 gap-1.5 bg-slate-200/60 dark:bg-[#182229]/40 p-1.5 rounded-2xl border border-slate-200/40 dark:border-white/5 select-none shrink-0 h-[38px] items-center shadow-inner flex md:hidden">
            {columns.map(col => (
              <button
                key={col.id}
                onClick={() => setActiveKanbanTab(col.id)}
                type="button"
                className={cn(
                  "flex-1 py-1.5 rounded-xl text-[10.5px] font-black transition-all flex items-center justify-center gap-1.5 cursor-pointer active:scale-95",
                  activeKanbanTab === col.id 
                    ? "bg-white dark:bg-white/10 shadow-sm text-emerald-600 dark:text-emerald-400 font-extrabold" 
                    : "text-slate-500 dark:text-[#aebac1] hover:text-slate-900"
                )}
              >
                <span>{col.title}</span>
                <span className="px-2 py-0.2 text-[8.5px] font-black rounded bg-slate-200 dark:bg-white/5 shrink-0">
                  {col.tickets.length}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Main Body */}
        <div className="flex-1 flex flex-col md:flex-row gap-4 min-h-0 md:h-full px-5 md:px-0 pb-5 md:pb-0">
          
          {activeView === 'dashboard' ? (
            <ClosedTicketsDashboard tickets={filteredTickets} />
          ) : (
            /* Kanban Board columns container (Always 100% wide for maximum visibility) */
            <div className="flex-grow overflow-visible md:overflow-hidden flex flex-col md:flex-row gap-4 min-w-0 transition-all duration-300 md:h-full w-full">
            {loading ? (
              <div className="flex-1 flex items-center justify-center flex-col gap-3 text-slate-400 dark:text-slate-500">
                <Loader2 className="animate-spin text-emerald-500" size={28} />
                <span className="text-xs font-semibold">Carregando tickets...</span>
              </div>
            ) : (
              <div className="flex-1 grid grid-cols-1 md:grid-cols-3 gap-4 h-fit md:h-full">
                {columns.map(col => {
                  const isVisible = activeKanbanTab === col.id;
                  
                  return (
                    <div 
                      key={col.id}
                      className={cn(
                        "flex flex-col h-fit md:h-full bg-slate-100/50 dark:bg-[#182229]/30 border rounded-[28px] overflow-hidden transition-all duration-200 shadow-sm border-slate-200/60 dark:border-white/10 backdrop-blur-md",
                        !isVisible ? "hidden md:flex" : "flex"
                      )}
                    >
                      {/* Column Header */}
                      <div className={cn("px-4 py-3 flex flex-col gap-0.5 shrink-0 select-none border-b border-slate-200/40 dark:border-white/5", col.headerBg)}>
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-black uppercase tracking-wider">{col.title}</span>
                          <span className={cn("px-2.5 py-0.5 rounded-full text-[9px] font-black shrink-0 shadow-xs", col.badgeBg)}>
                            {col.tickets.length}
                          </span>
                        </div>
                        <span className="text-[8.5px] font-bold opacity-75 uppercase tracking-wide text-left">{col.subtitle}</span>
                      </div>

                      {/* Column Content */}
                      <div className="flex-1 md:overflow-y-auto custom-scrollbar p-2.5 flex flex-col gap-2.5">
                        {col.tickets.length > 0 ? (
                          col.tickets.map(t => {
                            const totalMsg = t.metadata?.total_messages || 0;
                            const checklistItems = t.combinedChecklist || t.metadata?.checklist || [];
                            const resolvedCount = checklistItems.filter((i: any) => i.resolved).length;
                            const initial = t.contactName.charAt(0).toUpperCase();

                            return (
                              <div
                                key={t.id}
                                onClick={() => setSelectedTicket(t)}
                                className={cn(
                                  "group p-3 rounded-2xl border text-left cursor-pointer transition-all duration-300 bg-white hover:bg-slate-50 dark:bg-[#1f2c34]/50 dark:hover:bg-[#1f2c34]/80 hover:scale-[1.01] hover:-translate-y-0.5 active:scale-[0.98] hover:shadow-md dark:hover:shadow-[0_12px_35px_rgba(0,0,0,0.35)] flex flex-col gap-1.5 relative border-slate-200/60 dark:border-white/10",
                                  selectedTicket?.id === t.id && "border-emerald-500 dark:border-emerald-500/60 ring-1 ring-emerald-500/40 dark:ring-emerald-500/20 shadow-md",
                                  col.cardHoverBorder,
                                  col.cardLeftBorder
                                )}
                              >
                                {/* Top: Ticket ID + Company + Date */}
                                <div className="flex items-start justify-between gap-2 border-b border-slate-100 dark:border-white/5 pb-2">
                                  <div className="flex flex-col gap-1 min-w-0">
                                    <div className="flex items-center gap-1 flex-wrap">
                                      <span className="px-1.5 py-0.5 rounded-lg text-[8.5px] font-black uppercase tracking-wider bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400 border border-emerald-500/25 dark:border-emerald-500/15 shrink-0">
                                        {t.chamadosCount > 1 ? `#${t.ticketIds.length > 2 ? t.ticketIds.slice(0, 2).join(', #') + ' (+' + (t.ticketIds.length - 2) + ')' : t.ticketIds.join(', #')}` : `#${t.id}`}
                                      </span>
                                      <span className={cn("text-[8.5px] font-black px-1.5 py-0.5 rounded-lg truncate max-w-[120px] md:max-w-[150px] uppercase tracking-wider inline-block", col.companyBadgeClass)}>
                                        🏢 {t.companyFantasyName || 'Empresa Própria'}
                                      </span>
                                    </div>
                                    {t.companyName && t.companyName.toLowerCase() !== t.companyFantasyName?.toLowerCase() && (
                                      <span className="text-[8px] font-semibold text-slate-400 dark:text-slate-500 pl-0.5 truncate max-w-[125px] md:max-w-[160px]">
                                        {t.companyName}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex flex-col items-end text-right shrink-0 text-[8px] font-bold text-slate-400 dark:text-slate-500 gap-0.5">
                                    <span className="text-slate-400 dark:text-[#aebac1]">
                                      {formatOvernightTime(t.opened_at, t.closed_at)}
                                    </span>
                                    <span className="text-emerald-600 dark:text-emerald-400 font-extrabold">
                                      {formatOvernightTime(t.closed_at, t.opened_at)}
                                    </span>
                                  </div>
                                </div>

                                {/* Middle: Avatar + Info */}
                                <div className="flex items-center gap-2 py-0.5">
                                  <div className="relative shrink-0">
                                    {t.profile_picture_url ? (
                                      <img 
                                        src={t.profile_picture_url} 
                                        alt={t.contactName} 
                                        className="w-8 h-8 rounded-full object-cover border border-slate-200 dark:border-white/15 ring-2 ring-emerald-500/20 dark:ring-white/10 shadow-sm shrink-0"
                                        onError={(e) => {
                                          e.currentTarget.style.display = 'none';
                                          if (e.currentTarget.nextElementSibling) {
                                            e.currentTarget.nextElementSibling.classList.remove('hidden');
                                            e.currentTarget.nextElementSibling.classList.add('flex');
                                          }
                                        }}
                                      />
                                    ) : null}
                                    <div className={cn(
                                      "w-8 h-8 rounded-full bg-gradient-to-tr text-white font-black text-[10px] flex items-center justify-center shadow-inner shrink-0 ring-2 ring-white/10",
                                      col.avatarGradient,
                                      t.profile_picture_url ? "hidden" : "flex"
                                    )}>
                                      {initial}
                                    </div>
                                  </div>
                                  <div className="flex flex-col min-w-0 text-left">
                                    <span className="text-xs font-black text-slate-800 dark:text-[#e9edef] truncate">
                                      {t.contactName}
                                    </span>
                                    <span className="text-[9.5px] text-slate-500 dark:text-slate-400 font-bold truncate mt-0.5">
                                      Atendente: <strong className="text-slate-700 dark:text-slate-300 font-black">{t.operatorName}</strong>
                                    </span>
                                  </div>
                                </div>

                                {/* Problem description / Multiple Chamados Problems */}
                                {t.chamadosCount > 1 && t.subTickets ? (
                                  <div className="bg-slate-50/50 dark:bg-black/25 p-2.5 rounded-xl border border-slate-100 dark:border-white/5 flex flex-col gap-0.5">
                                    <span className="font-extrabold text-[8px] text-slate-400 dark:text-slate-500 uppercase tracking-wide flex items-center justify-between select-none">
                                      <span>Problemas do Dia ({t.chamadosCount}):</span>
                                    </span>
                                    <div className="flex flex-col gap-0.5 text-[9.5px] text-slate-600 dark:text-[#e9edef] leading-tight">
                                      {t.subTickets.slice(0, 2).map((st: any) => (
                                        <div key={st.id} className="line-clamp-1">
                                          <strong className="text-emerald-600 dark:text-emerald-400 font-extrabold mr-1">#{st.id}:</strong>
                                          {st.problem_description || 'Atendimento/Solicitação'}
                                        </div>
                                      ))}
                                      {t.subTickets.length > 2 && (
                                        <span className="text-[8px] font-bold text-slate-400 dark:text-slate-500 pl-0.5 mt-0.5">
                                          + {t.subTickets.length - 2} chamados unificados
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                ) : (
                                  t.problem_description && (
                                    <p className="text-[9.5px] text-slate-600 dark:text-[#e9edef] leading-snug line-clamp-2 bg-slate-50/50 dark:bg-black/25 p-2.5 rounded-xl border border-slate-100 dark:border-white/5">
                                      <span className="font-extrabold text-[8px] text-slate-400 dark:text-slate-500 uppercase tracking-wide mr-1 select-none text-left block mb-0.5">Problema:</span>
                                      {t.problem_description}
                                    </p>
                                  )
                                )}

                                {/* Bottom Statistics Footer */}
                                <div className="pt-1.5 border-t border-slate-100 dark:border-white/5 flex items-center justify-between flex-wrap gap-1.5 text-[8.5px] font-black text-slate-400 select-none">
                                  <div className="flex items-center gap-1.5">
                                    <span className="flex items-center gap-0.5"><Clock size={10} className="text-slate-400 dark:text-slate-500" /> <span className="font-bold text-slate-600 dark:text-[#e9edef]">{t.duration}</span></span>
                                    <span>•</span>
                                    <span className="flex items-center gap-0.5"><MessageSquare size={10} className="text-slate-400 dark:text-slate-500" /> <span className="font-bold text-slate-600 dark:text-[#e9edef]">{totalMsg}</span></span>
                                  </div>
                                  
                                  <div className="flex items-center gap-1">
                                    {(t.metadata?.error_log || t.problem_description === "Erro no processamento do problema." || t.metadata?.summary === "Erro ao gerar resumo da solução.") && (
                                      <span className="px-1.5 py-0.5 bg-rose-500/10 text-rose-600 dark:text-rose-400 rounded-md text-[8px] font-black animate-pulse flex items-center gap-0.5 shrink-0 border border-rose-500/20">
                                        <AlertTriangle size={9} /> Falha I.A.
                                      </span>
                                    )}
                                    {checklistItems.length > 0 && (
                                      <span className={cn(
                                        "px-1.5 py-0.5 rounded-md text-[8px] font-black flex items-center gap-0.5 shrink-0 transition-colors border",
                                        resolvedCount === checklistItems.length
                                          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20"
                                          : "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20"
                                      )}>
                                        <CheckCircle2 size={9} /> {resolvedCount}/{checklistItems.length} Checklist
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })
                        ) : (
                          <div className="flex-1 flex items-center justify-center flex-col gap-3 p-6 text-slate-400 dark:text-slate-500 border border-dashed border-slate-200/80 dark:border-white/5 rounded-2xl bg-white/40 dark:bg-black/15 min-h-[160px] animate-in fade-in duration-300">
                            <div className="w-11 h-11 rounded-2xl bg-slate-100 dark:bg-white/5 border border-slate-200 dark:border-white/10 flex items-center justify-center text-slate-400 dark:text-slate-500 shadow-inner">
                              <CheckCircle2 size={20} className="opacity-60" />
                            </div>
                            <div className="flex flex-col items-center gap-1 text-center">
                              <span className="text-xs font-black text-slate-700 dark:text-[#e9edef]">Zero tickets nesta categoria</span>
                              <span className="text-[10px] text-slate-400 dark:text-slate-500 font-medium max-w-[200px]">
                                Todos os atendimentos foram concluídos ou estão em outras colunas.
                              </span>
                            </div>
                          </div>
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
        {selectedTicket && (
          <div 
            className="fixed inset-0 z-[130] bg-slate-900/80 dark:bg-black/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 animate-in fade-in duration-200"
            onClick={() => setSelectedTicket(null)}
          >
            <div 
              className="w-full max-w-4xl max-h-[90dvh] bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 rounded-[32px] shadow-[0_25px_60px_rgba(0,0,0,0.5)] flex flex-col overflow-hidden animate-in zoom-in-95 duration-200 text-left relative"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Detail Modal Header */}
              <div className="px-6 py-4.5 bg-white dark:bg-[#202c33] border-b border-slate-200/60 dark:border-white/10 flex items-center justify-between shrink-0 shadow-xs">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="p-2.5 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded-2xl border border-emerald-500/20 shrink-0">
                    <Ticket size={22} />
                  </div>
                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-base font-black text-slate-800 dark:text-white uppercase tracking-wider">
                        Ticket #{selectedTicket.ticketIds ? selectedTicket.ticketIds.join(', #') : selectedTicket.id}
                      </h4>
                      {selectedTicket.chamadosCount > 1 && (
                        <span className="px-2.5 py-0.5 rounded-lg text-[10px] font-black uppercase tracking-wider bg-purple-500/10 text-purple-600 dark:bg-purple-500/20 dark:text-purple-300 border border-purple-500/25 dark:border-purple-500/15">
                          {selectedTicket.chamadosCount} Chamados Unificados
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-extrabold text-emerald-600 dark:text-emerald-400 uppercase tracking-wide truncate mt-0.5">
                      🏢 {selectedTicket.companyFantasyName || 'Empresa Própria'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {/* Menu de Opções */}
                  <div className="relative">
                    <button
                      onClick={() => setShowTicketMenu(!showTicketMenu)}
                      className="p-2 rounded-xl bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer flex items-center justify-center border border-slate-200/50 dark:border-white/5"
                      title="Mais opções"
                    >
                      <MoreVertical size={16} />
                    </button>
                    {showTicketMenu && (
                      <div className="absolute right-0 mt-2 w-64 bg-white dark:bg-[#202c33] border border-slate-200 dark:border-white/10 rounded-2xl shadow-2xl z-50 p-4 flex flex-col gap-3 animate-in fade-in slide-in-from-top-2 duration-150 text-left">
                        <div className="flex flex-col gap-1">
                          <span className="text-xs font-black uppercase text-rose-600 dark:text-rose-400 tracking-wider flex items-center gap-1">
                            🚫 Excluir de Relatórios & I.A.
                          </span>
                          <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 leading-normal">
                            Ignorar este contato e seus chamados nas métricas, dashboards e análise de I.A. ao encerrar.
                          </span>
                        </div>
                        <button
                          onClick={async () => {
                            try {
                              const newExcl = !selectedTicket.exclude_reports;
                              const { supabase } = await import('../services/supabase');
                              const { error } = await supabase
                                .from('contacts')
                                .update({ exclude_reports: newExcl })
                                .eq('id', selectedTicket.contact_id);
                              
                              if (!error) {
                                setSelectedTicket({
                                  ...selectedTicket,
                                  exclude_reports: newExcl
                                });
                                fetchClosedTickets();
                                setShowTicketMenu(false);
                              }
                            } catch (err) {
                              console.error(err);
                            }
                          }}
                          className={cn(
                            "w-full py-2 rounded-xl text-xs font-black uppercase transition-all duration-200 border cursor-pointer text-center",
                            selectedTicket.exclude_reports
                              ? "bg-rose-500 text-white border-rose-500 hover:bg-rose-600 shadow-sm"
                              : "bg-transparent text-rose-500 border-rose-500/20 hover:bg-rose-500/10"
                          )}
                        >
                          {selectedTicket.exclude_reports ? 'Ignorado nos Relatórios' : 'Ignorar nos Relatórios'}
                        </button>
                      </div>
                    )}
                  </div>
                  
                  <button
                    onClick={() => setSelectedTicket(null)}
                    className="p-2 rounded-xl bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer shrink-0 border border-slate-200/50 dark:border-white/5"
                    title="Fechar (Esc)"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              {/* Modal Body */}
              <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-5 custom-scrollbar">
                {/* Contact & Operator Info Banner */}
                <div className="bg-white dark:bg-[#202c33]/70 p-4 rounded-2xl border border-slate-200/60 dark:border-white/5 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    {selectedTicket.profile_picture_url ? (
                      <img 
                        src={selectedTicket.profile_picture_url} 
                        alt={selectedTicket.contactName} 
                        className="w-12 h-12 rounded-full object-cover border-2 border-emerald-500/30 shadow-md shrink-0"
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                          if (e.currentTarget.nextElementSibling) {
                            e.currentTarget.nextElementSibling.classList.remove('hidden');
                            e.currentTarget.nextElementSibling.classList.add('flex');
                          }
                        }}
                      />
                    ) : null}
                    <div className={cn(
                      "w-12 h-12 rounded-full bg-gradient-to-tr from-emerald-500 to-teal-500 text-white font-black text-base flex items-center justify-center shadow-md shrink-0",
                      selectedTicket.profile_picture_url ? "hidden" : "flex"
                    )}>
                      {selectedTicket.contactName.charAt(0).toUpperCase()}
                    </div>
                    <div className="flex flex-col text-left">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-base font-black text-slate-800 dark:text-white">
                          {selectedTicket.contactName}
                        </span>
                        {selectedTicket.exclude_reports && (
                          <span className="px-2 py-0.5 rounded-md text-[9.5px] font-black uppercase tracking-wider bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/25 flex items-center gap-1">
                            🚫 Colaborador (Excluído das Análises)
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-slate-500 dark:text-slate-400 font-semibold flex items-center gap-1 mt-0.5">
                        <User size={13} className="text-emerald-500 shrink-0" /> Atendente responsável: <strong className="text-slate-700 dark:text-slate-200 font-bold">{selectedTicket.operatorName}</strong>
                      </span>
                    </div>
                  </div>

                  {/* Action Button: Toggle exclude from reports & AI */}
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const newExcl = !selectedTicket.exclude_reports;
                        const { supabase } = await import('../services/supabase');
                        const { error } = await supabase
                          .from('contacts')
                          .update({ exclude_reports: newExcl })
                          .eq('id', selectedTicket.contact_id);
                        
                        if (!error) {
                          setSelectedTicket({
                            ...selectedTicket,
                            exclude_reports: newExcl
                          });
                          fetchClosedTickets();
                        }
                      } catch (err) {
                        console.error('Erro ao atualizar exclusão de relatórios do contato:', err);
                      }
                    }}
                    className={cn(
                      "px-4 py-2 rounded-xl text-xs font-black transition-all duration-200 flex items-center gap-2 cursor-pointer shrink-0 border shadow-sm active:scale-95",
                      selectedTicket.exclude_reports
                        ? "bg-rose-500 text-white border-rose-500 hover:bg-rose-600 shadow-rose-500/20"
                        : "bg-slate-100 dark:bg-white/5 hover:bg-rose-500/10 text-slate-700 dark:text-slate-200 hover:text-rose-600 dark:hover:text-rose-400 border-slate-200 dark:border-white/10"
                    )}
                    title={selectedTicket.exclude_reports ? "Clique para voltar a incluir este contato nos relatórios e análises de I.A." : "Ignorar este colaborador/contato das métricas, relatórios e análises de I.A."}
                  >
                    {selectedTicket.exclude_reports ? (
                      <>
                        <ShieldAlert size={15} className="shrink-0 animate-pulse" />
                        <span>Ignorado nas Análises</span>
                      </>
                    ) : (
                      <>
                        <UserMinus size={15} className="text-rose-500 shrink-0" />
                        <span>Remover das Análises</span>
                      </>
                    )}
                  </button>
                </div>

                {/* AI Error Log Warning */}
                {(selectedTicket.metadata?.error_log || selectedTicket.problem_description === "Erro no processamento do problema." || selectedTicket.metadata?.summary === "Erro ao gerar resumo da solução.") && (
                  <div className="bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:text-rose-400 p-4 rounded-2xl text-xs flex flex-col gap-2 leading-relaxed font-sans shrink-0 border-l-[4px] border-l-rose-500 shadow-xs">
                    <div className="flex items-center gap-1.5 font-black uppercase tracking-wider text-[11px]">
                      <AlertTriangle size={15} className="text-rose-500 animate-pulse" />
                      <span>Falha no Processamento da I.A.</span>
                    </div>
                    <p className="font-semibold text-slate-800 dark:text-rose-250 select-text">
                      {selectedTicket.metadata?.error_log || "A chave de API do Gemini pode estar incorreta, ausente ou instável. O chamado foi encerrado manualmente sem o preenchimento automático das anotações."}
                    </p>
                  </div>
                )}

                {/* Timing Cards Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3.5 bg-white dark:bg-[#202c33]/50 rounded-2xl border border-slate-200/60 dark:border-white/5 flex flex-col shadow-xs">
                    <span className="text-slate-400 dark:text-slate-500 font-extrabold uppercase text-[9px] tracking-wider mb-1 flex items-center gap-1">
                      <Clock size={11} className="text-blue-500" /> Início
                    </span>
                    <span className="font-bold text-slate-700 dark:text-slate-200">
                      {formatDateSafe(selectedTicket.opened_at)}
                    </span>
                  </div>
                  <div className="p-3.5 bg-white dark:bg-[#202c33]/50 rounded-2xl border border-slate-200/60 dark:border-white/5 flex flex-col shadow-xs">
                    <span className="text-slate-400 dark:text-slate-500 font-extrabold uppercase text-[9px] tracking-wider mb-1 flex items-center gap-1">
                      <CheckCircle2 size={11} className="text-emerald-500" /> Encerramento
                    </span>
                    <span className="font-bold text-slate-700 dark:text-slate-200">
                      {formatDateSafe(selectedTicket.closed_at)}
                    </span>
                  </div>
                  <div className="p-3.5 bg-white dark:bg-[#202c33]/50 rounded-2xl border border-slate-200/60 dark:border-white/5 flex flex-col shadow-xs">
                    <span className="text-slate-400 dark:text-slate-500 font-extrabold uppercase text-[9px] tracking-wider mb-1 flex items-center gap-1">
                      <Clock size={11} className="text-amber-500" /> Duração Total
                    </span>
                    <span className="font-bold text-slate-700 dark:text-slate-200">{selectedTicket.duration}</span>
                  </div>
                  <div className="p-3.5 bg-white dark:bg-[#202c33]/50 rounded-2xl border border-slate-200/60 dark:border-white/5 flex flex-col shadow-xs">
                    <span className="text-slate-400 dark:text-slate-500 font-extrabold uppercase text-[9px] tracking-wider mb-1 flex items-center gap-1">
                      <MessageSquare size={11} className="text-indigo-500" /> Mensagens
                    </span>
                    <span className="font-bold text-slate-700 dark:text-slate-200">{selectedTicket.metadata?.total_messages || 0} trocadas</span>
                  </div>
                </div>

                {/* Problem Description */}
                {selectedTicket.problem_description && (
                  <div className="flex flex-col gap-2 bg-white dark:bg-[#202c33]/60 p-4 rounded-2xl border border-slate-200/60 dark:border-white/5 shadow-xs">
                    <span className="text-[10px] uppercase font-black text-slate-400 dark:text-slate-500 tracking-wider">
                      {selectedTicket.chamadosCount > 1 ? `Descrição de Problemas do Dia (${selectedTicket.chamadosCount})` : 'Descrição do Problema'}
                    </span>
                    <p className="text-xs text-slate-700 dark:text-slate-200 font-semibold leading-relaxed select-text whitespace-pre-line">
                      {selectedTicket.problem_description}
                    </p>
                  </div>
                )}

                {/* Smart Summary & AI Predictive Insights */}
                {selectedTicket.metadata?.summary && (
                  <div className="flex flex-col gap-2 bg-blue-500/5 p-4 rounded-2xl border border-blue-500/15 dark:border-blue-500/10 shadow-xs border-l-[4px] border-l-blue-500">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] uppercase font-black text-blue-600 dark:text-blue-400 tracking-wider flex items-center gap-1.5">
                        <Sparkles size={13} /> Resumo Inteligente I.A.
                      </span>
                      {selectedTicket.metadata?.sentiment && (
                        <span className={cn(
                          "text-[9px] font-black px-2.5 py-0.5 rounded-full uppercase border",
                          selectedTicket.metadata.sentiment === 'Positivo' ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/20" :
                          selectedTicket.metadata.sentiment === 'Insatisfeito' ? "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/20" :
                          "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/20"
                        )}>
                          Sentimento: {selectedTicket.metadata.sentiment}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-200 font-semibold leading-relaxed select-text whitespace-pre-line">
                      {selectedTicket.metadata.summary}
                    </p>
                  </div>
                )}

                {/* Root Cause Analysis */}
                {selectedTicket.metadata?.root_cause && (
                  <div className="flex flex-col gap-1.5 bg-amber-500/5 p-4 rounded-2xl border border-amber-500/15 dark:border-amber-500/10 shadow-xs border-l-[4px] border-l-amber-500">
                    <span className="text-[10px] uppercase font-black text-amber-600 dark:text-amber-400 tracking-wider flex items-center gap-1.5">
                      <AlertCircle size={13} /> Causa Raiz Identificada (I.A.)
                    </span>
                    <p className="text-xs text-slate-700 dark:text-slate-200 font-semibold leading-relaxed select-text">
                      {selectedTicket.metadata.root_cause}
                    </p>
                  </div>
                )}

                {/* AI Improvement Suggestions */}
                {selectedTicket.metadata?.improvement_suggestions && selectedTicket.metadata.improvement_suggestions.length > 0 && (
                  <div className="flex flex-col gap-2 bg-purple-500/5 p-4 rounded-2xl border border-purple-500/15 dark:border-purple-500/10 shadow-xs border-l-[4px] border-l-purple-500">
                    <span className="text-[10px] uppercase font-black text-purple-600 dark:text-purple-400 tracking-wider flex items-center gap-1.5">
                      💡 Sugestões de Melhoria Contínua (I.A.)
                    </span>
                    <ul className="list-disc pl-4 space-y-1 text-xs text-slate-700 dark:text-slate-300 font-medium">
                      {selectedTicket.metadata.improvement_suggestions.map((sug: string, idx: number) => (
                        <li key={idx} className="select-text">{sug}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* RAG Knowledge Extractions */}
                {selectedTicket.metadata?.key_learnings && selectedTicket.metadata.key_learnings.length > 0 && (
                  <div className="flex flex-col gap-2 bg-cyan-500/5 p-4 rounded-2xl border border-cyan-500/15 dark:border-cyan-500/10 shadow-xs border-l-[4px] border-l-cyan-500">
                    <span className="text-[10px] uppercase font-black text-cyan-600 dark:text-cyan-400 tracking-wider flex items-center gap-1.5">
                      🧠 Aprendizados Extraídos para Base RAG
                    </span>
                    <ul className="list-disc pl-4 space-y-1 text-xs text-slate-700 dark:text-slate-300 font-medium">
                      {selectedTicket.metadata.key_learnings.map((lrn: string, idx: number) => (
                        <li key={idx} className="select-text">{lrn}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Combined Checklist */}
                {(selectedTicket.combinedChecklist || selectedTicket.metadata?.checklist) && Array.isArray(selectedTicket.combinedChecklist || selectedTicket.metadata?.checklist) && (selectedTicket.combinedChecklist || selectedTicket.metadata?.checklist).length > 0 && (
                  <div className="flex flex-col gap-3 bg-white dark:bg-[#202c33]/60 p-4 rounded-2xl border border-slate-200/60 dark:border-white/5 shadow-xs">
                    <span className="text-[10px] uppercase font-black text-slate-400 dark:text-slate-500 tracking-wider flex items-center gap-1.5">
                      <CheckSquare size={13} className="text-emerald-500" /> Checklist de Problemas {selectedTicket.chamadosCount > 1 ? `do Dia (${selectedTicket.chamadosCount} Chamados)` : ''}
                    </span>
                    <div className="flex flex-col gap-2">
                      {(selectedTicket.combinedChecklist || selectedTicket.metadata?.checklist).map((item: any, idx: number) => (
                        <div key={idx} className="flex items-center justify-between text-xs bg-slate-50 dark:bg-[#182229] p-3 rounded-xl border border-slate-200/60 dark:border-white/5 shadow-xs">
                          <span className="text-slate-700 dark:text-slate-200 font-semibold pr-3 text-left select-text">
                            {item.ticketId && <strong className="text-emerald-600 dark:text-emerald-400 font-extrabold mr-1.5">[#{item.ticketId}]</strong>}
                            {item.text}
                          </span>
                          <span className={cn(
                            "px-2.5 py-1 rounded-lg text-[9.5px] font-black uppercase shrink-0 border",
                            item.resolved 
                              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20" 
                              : "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20"
                          )}>
                            {item.resolved ? "Resolvido" : "Pendente"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Sub-Tickets Breakdown */}
                {selectedTicket.subTickets && selectedTicket.subTickets.length > 1 && (
                  <div className="flex flex-col gap-3 bg-white dark:bg-[#202c33]/60 p-4 rounded-2xl border border-slate-200/60 dark:border-white/5 shadow-xs">
                    <span className="text-[10px] uppercase font-black text-slate-400 dark:text-slate-500 tracking-wider flex items-center gap-1.5">
                      <History size={13} className="text-indigo-500" /> Histórico de Chamados Unificados ({selectedTicket.subTickets.length})
                    </span>
                    <div className="flex flex-col gap-3">
                      {selectedTicket.subTickets.map((st: any) => (
                        <div key={st.id} className="p-3.5 bg-slate-50 dark:bg-[#182229] rounded-xl border border-slate-200/60 dark:border-white/5 flex flex-col gap-2 text-left">
                          <div className="flex items-center justify-between">
                            <span className="px-2.5 py-0.5 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-black text-[10px] rounded-md border border-emerald-500/20">
                              Chamado #{st.id}
                            </span>
                            <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500">
                              {formatOvernightTime(st.opened_at, st.closed_at)} às {formatOvernightTime(st.closed_at, st.opened_at)} ({st.duration})
                            </span>
                          </div>
                          {st.problem_description && (
                            <p className="text-xs text-slate-700 dark:text-slate-200 font-semibold select-text">
                              <strong className="text-slate-400 dark:text-slate-500 uppercase text-[9px] block mb-0.5">Problema:</strong>
                              {st.problem_description}
                            </p>
                          )}
                          {st.resolution_summary && (
                            <p className="text-xs text-emerald-700 dark:text-emerald-300 font-semibold bg-emerald-500/10 p-2.5 rounded-lg border border-emerald-500/15 select-text">
                              <strong className="text-emerald-600 dark:text-emerald-400 uppercase text-[9px] block mb-0.5">Solução:</strong>
                              {st.resolution_summary}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Resolution Summary */}
                {selectedTicket.resolution_summary && (!selectedTicket.subTickets || selectedTicket.subTickets.length <= 1) && (
                  <div className="flex flex-col gap-2 bg-emerald-500/5 p-4 rounded-2xl border border-emerald-500/15 dark:border-emerald-500/10 shadow-xs border-l-[4px] border-l-emerald-500">
                    <span className="text-[10px] uppercase font-black text-emerald-600 dark:text-emerald-400 tracking-wider flex items-center gap-1.5">
                      <CheckCircle2 size={13} /> Resolução Completa
                    </span>
                    <p className="text-xs text-slate-800 dark:text-white font-bold leading-relaxed whitespace-pre-wrap select-text">
                      {selectedTicket.resolution_summary}
                    </p>
                  </div>
                )}

                {/* Operators Breakdown */}
                {selectedTicket.metadata?.operators && selectedTicket.metadata.operators.length > 0 && (
                  <div className="flex flex-col gap-2 bg-white dark:bg-[#202c33]/60 p-4 rounded-2xl border border-slate-200/60 dark:border-white/5 shadow-xs">
                    <span className="text-[10px] uppercase font-black text-slate-400 dark:text-slate-500 tracking-wider flex items-center gap-1.5">
                      <Users size={13} className="text-blue-500" /> Participação de Atendentes
                    </span>
                    <div className="flex flex-col gap-2">
                      {selectedTicket.metadata.operators.map((op: any, idx: number) => (
                        <div key={idx} className="flex justify-between text-xs text-slate-600 dark:text-slate-300 font-semibold border-b border-slate-200/40 dark:border-white/5 pb-2 last:border-b-0 last:pb-0">
                          <span>{op.name}</span>
                          <span className="font-bold text-slate-800 dark:text-white">{op.percentage}% ({op.count} msgs)</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}

