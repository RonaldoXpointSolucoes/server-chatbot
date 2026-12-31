import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { LayoutDashboard, Building, CreditCard, ScrollText, LogOut, Search, Plus, Activity, Lock, CheckCircle2, Shield, X, Loader2, Smartphone, Trash2, FolderTree, AlertTriangle, Pencil, Mail, Filter, SlidersHorizontal, Monitor, Zap } from 'lucide-react';
import { cn } from './ChatDashboard';
import { Navigate } from 'react-router-dom';
import { supabase, masterSupabase } from '../services/supabase';
import { buildEngineAuthHeaders, resolveEngineBaseUrl, XPOINT_PLATFORM_ADMIN_TENANT_ID } from '../utils/engineAuthHeaders';
import ThemeToggle from '../components/ThemeToggle';
import { BrlCurrencyInput } from '../components/ui/BrlCurrencyInput';
import {
  isRemoteAccessEnabledForCompany,
  parseAllowedEmailsInput,
  parseBulkRemoteMachinesInput,
  mergeCompanyRemoteMachines,
  getScopedCompanyRemoteConfig,
  serializeCompanyMachinesToBulkText,
  normalizeCompanyRelayConfig,
  formatRustDeskId,
} from '../utils/remoteAccess.mjs';

type TabType = 'overview' | 'companies' | 'economic_groups' | 'plans' | 'billing' | 'instances';

function RemoteAccessToggleSection({
  enabled,
  onToggle,
  companyName,
  groupLabel,
  onGroupLabelChange,
  machinesBulkText,
  onMachinesBulkTextChange,
  allowCompanyAdminManage,
  onAllowCompanyAdminManageChange,
}: {
  enabled: boolean;
  onToggle: (next: boolean) => void;
  companyName?: string;
  groupLabel: string;
  onGroupLabelChange: (next: string) => void;
  machinesBulkText: string;
  onMachinesBulkTextChange: (next: string) => void;
  allowCompanyAdminManage: boolean;
  onAllowCompanyAdminManageChange: (next: boolean) => void;
}) {
  const preview = useMemo(() => {
    if (!machinesBulkText?.trim()) return { machines: [], skippedCount: 0 };
    return parseBulkRemoteMachinesInput(machinesBulkText, { tenantId: 'preview-tenant' });
  }, [machinesBulkText]);

  return (
    <div className="rounded-2xl border border-indigo-500/25 bg-indigo-500/5 p-4 space-y-3.5">
      <label className="flex items-start justify-between gap-3 cursor-pointer">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-500 shrink-0 mt-0.5">
            <Monitor size={16} />
          </div>
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-white">
              Ativar Acesso Remoto (Grupo RustDesk da Empresa)
            </div>
            <p className="text-[11px] text-[#54656f] dark:text-[#aebac1] mt-0.5 leading-snug">
              Habilita o menu Acesso Remoto com isolamento estrito: usuários logados nesta empresa verão apenas as máquinas do grupo abaixo.
            </p>
          </div>
        </div>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => onToggle(e.target.checked)}
          className="mt-1 h-4 w-4 accent-indigo-600 rounded cursor-pointer shrink-0"
        />
      </label>

      {enabled && (
        <div className="space-y-3 pt-1 border-t border-indigo-500/15">
          <div>
            <label className="text-[11px] font-semibold text-[#54656f] dark:text-[#aebac1] uppercase tracking-wider block">
              Nome do Grupo de Máquinas da Empresa
            </label>
            <input
              type="text"
              value={groupLabel}
              onChange={(e) => onGroupLabelChange(e.target.value)}
              placeholder={companyName ? `Grupo ${companyName}` : 'Ex: Grupo X-Point Soluções'}
              className="w-full mt-1 bg-white dark:bg-[#111b21] dark:text-white border border-black/10 dark:border-white/10 rounded-xl px-3 py-2 text-xs outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-semibold text-[#54656f] dark:text-[#aebac1] uppercase tracking-wider flex items-center gap-1">
                <Zap size={12} className="text-indigo-500" />
                Automação: Máquinas Exclusivas RustDesk (1 por linha ou JSON)
              </label>
              {preview.machines.length > 0 && (
                <span className="text-[10.5px] font-bold text-emerald-600 dark:text-emerald-400">
                  ✓ {preview.machines.length} {preview.machines.length === 1 ? 'PC reconhecido' : 'PCs reconhecidos'}
                </span>
              )}
            </div>
            <textarea
              rows={4}
              value={machinesBulkText}
              onChange={(e) => onMachinesBulkTextChange(e.target.value)}
              placeholder={
                'Caixa 01 Frente | 123 456 789 | Frente de Caixa / PDV | SenhaOpcional\n' +
                'Servidor Principal - 987 654 321 - Servidores'
              }
              className="w-full mt-1.5 bg-white dark:bg-[#111b21] dark:text-white border border-black/10 dark:border-white/10 rounded-xl px-3 py-2 text-xs font-mono outline-none focus:border-indigo-500"
            />
            {preview.machines.length > 0 && (
              <div className="mt-1.5 max-h-28 overflow-y-auto rounded-xl bg-white/80 dark:bg-[#111b21]/80 border border-black/5 dark:border-white/5 px-2.5 py-1.5 divide-y divide-black/5 dark:divide-white/5">
                {preview.machines.map((m) => (
                  <div key={m.rustdeskId} className="py-1 flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                      {m.name} <span className="text-indigo-500 font-normal">({m.groupName})</span>
                    </span>
                    <span className="font-mono text-slate-600 dark:text-cyan-300 shrink-0">
                      {formatRustDeskId(m.rustdeskId)}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <p className="text-[10.5px] text-[#54656f] dark:text-[#8696a0] mt-1">
              Aceita texto livre (&quot;Nome - ID - Setor&quot;), planilha Excel/CSV ou JSON. Isolado 100% nesta empresa.
            </p>
          </div>

          <label className="flex items-center gap-2.5 cursor-pointer pt-0.5">
            <input
              type="checkbox"
              checked={allowCompanyAdminManage}
              onChange={(e) => onAllowCompanyAdminManageChange(e.target.checked)}
              className="h-3.5 w-3.5 accent-indigo-600 rounded"
            />
            <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Permitir que o administrador desta empresa adicione/edite máquinas do próprio grupo no CRM
            </span>
          </label>
        </div>
      )}
    </div>
  );
}

export default function AdminDashboard() {
  const [activeTab, setActiveTab] = useState<TabType>('overview');
  const [companies, setCompanies] = useState<any[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const [economicGroups, setEconomicGroups] = useState<any[]>([]);
  const [instances, setInstances] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'trial' | 'suspended'>('all');
  const [planFilter, setPlanFilter] = useState<string>('all');
  const [showNewCompany, setShowNewCompany] = useState(false);
  const [newCompany, setNewCompany] = useState({
    name: '',
    plan_id: '',
    instance: '',
    email: '',
    password: '',
    economic_group_id: '',
    google_email: '',
    remote_access_enabled: false,
    allowed_google_emails_text: '',
    remote_group_label: '',
    remote_machines_bulk_text: '',
    remote_allow_company_admin: true,
  });
  
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [showEditGroup, setShowEditGroup] = useState<any>(null);
  const [newGroup, setNewGroup] = useState({ name: '', owner_email: '' });
  const [editGroupCompanyIds, setEditGroupCompanyIds] = useState<string[]>([]);
  const [newGroupCompanyIds, setNewGroupCompanyIds] = useState<string[]>([]);

  const openEditGroup = (group: any) => {
    setShowEditGroup(group);
    const linked = companies.filter(c => c.economic_group_id === group.id).map(c => c.id);
    setEditGroupCompanyIds(linked);
  };
  
  const [showDeleteModal, setShowDeleteModal] = useState<{type: 'company'|'group', id: string, name: string} | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  
  const [showEditCompany, setShowEditCompany] = useState<any>(null);
  const [showNewPlan, setShowNewPlan] = useState(false);
  const [newPlan, setNewPlan] = useState({ name: '', price: 0, max_users: 1, max_connections: 1 });
  
  const navigate = useNavigate();
  const hasAdminToken = typeof window !== 'undefined' && Boolean(sessionStorage.getItem('admin_token'));

  useEffect(() => {
    if (hasAdminToken) {
      fetchData();
    }
  }, [activeTab, hasAdminToken]);

  const apiUrl = import.meta.env.VITE_API_URL || resolveEngineBaseUrl();

  const fetchData = async () => {
    setLoading(true);
    try {
      // Prioriza consultas diretas e paralelas via masterSupabase (Service Role) com máxima performance
      const [compRes, plansRes, groupsRes, instRes] = await Promise.all([
        masterSupabase.from('companies').select('*, plans(name)').order('created_at', { ascending: false }),
        masterSupabase.from('plans').select('*'),
        masterSupabase.from('economic_groups').select('*'),
        masterSupabase.from('whatsapp_instances').select('id, display_name, phone_number, status, tenant_id').order('display_name', { ascending: true })
      ]);

      if (compRes?.data) setCompanies(compRes.data);
      if (plansRes?.data) setPlans(plansRes.data);
      if (groupsRes?.data) setEconomicGroups(groupsRes.data);
      if (instRes?.data) setInstances(instRes.data);
    } catch (e) {
      console.error('Error fetching admin data via masterSupabase:', e);
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 4000);
        const adminHeaders = await buildEngineAuthHeaders(XPOINT_PLATFORM_ADMIN_TENANT_ID, { includeContentType: false });
        const [compRes, plansRes] = await Promise.all([
          fetch(`${apiUrl}/api/v1/admin/companies`, { headers: adminHeaders, signal: controller.signal }).then(r => r.ok ? r.json() : null).catch(() => null),
          fetch(`${apiUrl}/api/v1/admin/plans`, { headers: adminHeaders, signal: controller.signal }).then(r => r.ok ? r.json() : null).catch(() => null)
        ]);
        clearTimeout(timeoutId);
        if (compRes && Array.isArray(compRes)) setCompanies(compRes);
        if (plansRes && Array.isArray(plansRes)) setPlans(plansRes);
      } catch (fallbackErr) {
        console.warn('Fallback API error:', fallbackErr);
      }
    } finally {
      setLoading(false);
    }
  };


  // Filtro Inteligente Multi-Campos (Nome, Plano, Instância, Telefone, E-mail, ID e Grupo)
  const filteredCompanies = useMemo(() => {
    return companies.filter(comp => {
      // 1. Filtro por Status
      if (statusFilter !== 'all' && comp.status !== statusFilter) {
        return false;
      }

      // 2. Filtro por Plano
      const planName = comp.plans?.name || plans.find(p => p.id === comp.plan_id)?.name || '';
      if (planFilter !== 'all') {
        const matchesPlan = comp.plan_id === planFilter || planName.toLowerCase() === planFilter.toLowerCase();
        if (!matchesPlan) return false;
      }

      // 3. Busca Global por Termo
      if (!searchTerm.trim()) return true;
      const term = searchTerm.toLowerCase().trim();

      // Instância
      const rawInst = comp.evolution_api_instance || '';
      const matchedInst = instances.find(i => i.id === rawInst || i.display_name === rawInst || i.tenant_id === comp.id);
      const instName = (matchedInst?.display_name || rawInst || '').toLowerCase();
      const instPhone = (matchedInst?.phone_number || '').toLowerCase();

      // Grupo Econômico
      const groupName = (economicGroups.find(g => g.id === comp.economic_group_id)?.name || '').toLowerCase();

      const name = (comp.name || '').toLowerCase();
      const email = (comp.email || '').toLowerCase();
      const googleEmail = (comp.settings?.google_email || '').toLowerCase();
      const id = (comp.id || '').toLowerCase();
      const pName = planName.toLowerCase();

      return (
        name.includes(term) ||
        email.includes(term) ||
        googleEmail.includes(term) ||
        pName.includes(term) ||
        instName.includes(term) ||
        instPhone.includes(term) ||
        groupName.includes(term) ||
        id.includes(term)
      );
    });
  }, [companies, plans, instances, economicGroups, searchTerm, statusFilter, planFilter]);

  if (!hasAdminToken) {
    return <Navigate to="/admin/login" replace />;
  }

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    let groupId: string | null = null;
    try {
      const res = await fetch(`${apiUrl}/api/v1/admin/economic-groups`, {
        method: 'POST',
        headers: await buildEngineAuthHeaders(XPOINT_PLATFORM_ADMIN_TENANT_ID),
        body: JSON.stringify(newGroup)
      });
      if (res.ok) {
        const resData = await res.json().catch(() => null);
        if (Array.isArray(resData) && resData[0]?.id) groupId = resData[0].id;
        else if (resData && resData.id) groupId = resData.id;
      }
    } catch (err) {
      console.warn('API error creating group:', err);
    }

    if (!groupId) {
      const { data: created } = await masterSupabase.from('economic_groups').insert(newGroup).select().single();
      if (created) groupId = created.id;
    }

    if (groupId && newGroupCompanyIds.length > 0) {
      await masterSupabase.from('companies').update({ economic_group_id: groupId }).in('id', newGroupCompanyIds);
    }

    setShowNewGroup(false);
    setNewGroup({ name: '', owner_email: '' });
    setNewGroupCompanyIds([]);
    fetchData();
  };

  const handleUpdateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!showEditGroup) return;
    setLoading(true);
    const groupId = showEditGroup.id;

    try {
      await fetch(`${apiUrl}/api/v1/admin/economic-groups/${groupId}`, {
        method: 'PUT',
        headers: await buildEngineAuthHeaders(XPOINT_PLATFORM_ADMIN_TENANT_ID),
        body: JSON.stringify({
          name: showEditGroup.name,
          owner_email: showEditGroup.owner_email
        })
      }).catch(() => null);

      await masterSupabase.from('economic_groups').update({
        name: showEditGroup.name,
        owner_email: showEditGroup.owner_email
      }).eq('id', groupId);

      // Sincronizar as empresas do grupo
      const currentLinkedIds = companies.filter(c => c.economic_group_id === groupId).map(c => c.id);
      
      // 1. Remover empresas desmarcadas
      const toUnlink = currentLinkedIds.filter(id => !editGroupCompanyIds.includes(id));
      if (toUnlink.length > 0) {
        await masterSupabase.from('companies').update({ economic_group_id: null }).in('id', toUnlink);
      }

      // 2. Vincular empresas marcadas
      const toLink = editGroupCompanyIds.filter(id => !currentLinkedIds.includes(id));
      if (toLink.length > 0) {
        await masterSupabase.from('companies').update({ economic_group_id: groupId }).in('id', toLink);
      }
    } catch (err: any) {
      console.error('Erro ao atualizar grupo:', err);
    }
    setShowEditGroup(null);
    fetchData();
  };

  const handleDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!showDeleteModal || deleteConfirmText !== showDeleteModal.name) return;
    setLoading(true);
    const endpoint = showDeleteModal.type === 'company' ? 'companies' : 'economic-groups';
    
    try {
      await fetch(`${apiUrl}/api/v1/admin/${endpoint}/${showDeleteModal.id}`, {
        method: 'DELETE',
        headers: await buildEngineAuthHeaders(XPOINT_PLATFORM_ADMIN_TENANT_ID, { includeContentType: false })
      });
    } catch (err) {
      const table = showDeleteModal.type === 'company' ? 'companies' : 'economic_groups';
      await supabase.from(table).delete().eq('id', showDeleteModal.id);
    }
    
    setShowDeleteModal(null);
    setDeleteConfirmText('');
    fetchData();
  };

  const handleCreateCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    
    let createdCompanyId: string | null = null;
    let success = false;
    const selectedInst = newCompany.instance || null;

    const parsedAllowedEmails = parseAllowedEmailsInput(newCompany.allowed_google_emails_text);
    const payload = {
      name: newCompany.name,
      plan_id: newCompany.plan_id || null,
      evolution_api_instance: selectedInst,
      email: newCompany.email,
      password: newCompany.password,
      global_api_key: crypto.randomUUID(),
      economic_group_id: newCompany.economic_group_id || null,
      status: 'active',
      settings: {
        ...(newCompany.google_email?.trim() ? { google_email: newCompany.google_email.trim().toLowerCase() } : {}),
        remote_access_enabled: Boolean(newCompany.remote_access_enabled),
        ...(parsedAllowedEmails.length > 0 ? { allowed_google_emails: parsedAllowedEmails } : {}),
      },
      current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    };

    try {
      const res = await fetch(`${apiUrl}/api/v1/admin/companies`, {
        method: 'POST',
        headers: await buildEngineAuthHeaders(XPOINT_PLATFORM_ADMIN_TENANT_ID),
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const resData = await res.json().catch(() => null);
        const createdObj = Array.isArray(resData) ? resData[0] : resData;
        if (createdObj && createdObj.id) createdCompanyId = createdObj.id;
        success = true;
      }
    } catch (err) {
      console.warn('API error, using Supabase fallback', err);
    }

    if (!success || !createdCompanyId) {
      const { data: compData, error: compErr } = await masterSupabase
        .from('companies')
        .insert(payload)
        .select()
        .single();

      if (compErr) {
        alert(`Erro ao criar empresa: ${compErr.message}`);
        setLoading(false);
        return;
      } else if (compData) {
        createdCompanyId = compData.id;
      }
    }

    if (createdCompanyId) {
      // 0. Se Acesso Remoto e máquinas em lote foram informados, salva o grupo estritamente vinculado ao novo tenantId
      if (newCompany.remote_access_enabled) {
        try {
          const parsedBulk = parseBulkRemoteMachinesInput(newCompany.remote_machines_bulk_text, {
            tenantId: createdCompanyId,
          });
          const remoteMachinesConfig = {
            tenantId: createdCompanyId,
            groupLabel:
              newCompany.remote_group_label?.trim() ||
              (newCompany.name ? `Grupo ${newCompany.name}` : 'Grupo da Empresa'),
            relay: normalizeCompanyRelayConfig({
              mode: 'xpoint_relay',
              allowCompanyAdminManage: newCompany.remote_allow_company_admin !== false,
            }),
            machines: parsedBulk.machines,
            updatedAt: new Date().toISOString(),
            updatedBy: 'SaaS Master',
          };
          await masterSupabase
            .from('companies')
            .update({
              settings: {
                ...(payload.settings || {}),
                remote_access_enabled: true,
                remote_machines_config: remoteMachinesConfig,
              },
            })
            .eq('id', createdCompanyId);
        } catch (remErr) {
          console.warn('Erro ao provisionar grupo de máquinas RustDesk na nova empresa:', remErr);
        }
      }

      // 1. Sincronizar / Criar usuário administrador em tenant_users
      if (newCompany.email) {
        try {
          const userPayload = {
            tenant_id: createdCompanyId,
            user_id: crypto.randomUUID(),
            email: newCompany.email.trim().toLowerCase(),
            password: newCompany.password.trim(),
            full_name: `Admin - ${newCompany.name}`,
            role: 'admin',
            allowed_instances: selectedInst ? [selectedInst] : [],
            allowed_companies: [createdCompanyId]
          };
          await masterSupabase.from('tenant_users').insert(userPayload);
        } catch (uErr) {
          console.warn('Erro ao criar tenant_user admin:', uErr);
        }
      }

      // 2. Se uma instância foi selecionada, vincular seu tenant_id e habilitar para o Chat
      if (selectedInst) {
        try {
          const { data: instData } = await masterSupabase.from('whatsapp_instances')
            .select('id, settings')
            .or(`id.eq.${selectedInst},display_name.eq.${selectedInst}`)
            .maybeSingle();

          const instUuid = instData?.id || selectedInst;
          const currentSettings = instData?.settings || {};
          const updatedSettings = {
            ...currentSettings,
            chat_enabled: true,
            is_api_only: false
          };

          await masterSupabase.from('whatsapp_instances')
            .update({ 
              tenant_id: createdCompanyId,
              settings: updatedSettings
            })
            .eq('id', instUuid);

          await masterSupabase.from('conversations')
            .update({ tenant_id: createdCompanyId })
            .eq('instance_id', instUuid);
        } catch (instErr) {
          console.error('Erro ao associar instância à empresa:', instErr);
        }
      }
    }
    
    setShowNewCompany(false);
    setNewCompany({
      name: '',
      plan_id: '',
      instance: '',
      email: '',
      password: '',
      economic_group_id: '',
      google_email: '',
      remote_access_enabled: false,
      allowed_google_emails_text: '',
      remote_group_label: '',
      remote_machines_bulk_text: '',
      remote_allow_company_admin: true,
    });
    fetchData();
  };

  const handleLogout = () => {
    sessionStorage.removeItem('saas_admin');
    sessionStorage.removeItem('admin_token');
    navigate('/admin/login');
  };

  const handleUpdateCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    
    const companyId = showEditCompany.id;
    const selectedInst = showEditCompany.evolution_api_instance || null;

    try {
      await fetch(`${apiUrl}/api/v1/admin/companies/${companyId}`, {
        method: 'PUT',
        headers: await buildEngineAuthHeaders(XPOINT_PLATFORM_ADMIN_TENANT_ID),
        body: JSON.stringify({
          name: showEditCompany.name,
          plan_id: showEditCompany.plan_id,
          evolution_api_instance: selectedInst,
          email: showEditCompany.email,
          password: showEditCompany.password,
          status: showEditCompany.status,
          economic_group_id: showEditCompany.economic_group_id || null,
          current_period_end: new Date(showEditCompany.current_period_end)
        })
      }).catch(() => null);

      const parsedAllowedEmails = parseAllowedEmailsInput(showEditCompany.allowed_google_emails_text);
      const existingScopedRemote = getScopedCompanyRemoteConfig(showEditCompany, companyId);
      const parsedBulkMachines =
        typeof showEditCompany.remote_machines_bulk_text === 'string'
          ? parseBulkRemoteMachinesInput(showEditCompany.remote_machines_bulk_text, {
              tenantId: companyId,
            }).machines
          : existingScopedRemote.machines;
      const mergedRemoteMachines = mergeCompanyRemoteMachines(
        existingScopedRemote.machines,
        parsedBulkMachines,
        { tenantId: companyId, mode: 'replace' }
      );
      const nextRemoteMachinesConfig = {
        tenantId: companyId,
        groupLabel:
          String(
            showEditCompany.remote_group_label ||
              existingScopedRemote.groupLabel ||
              `Grupo ${showEditCompany.name}`
          ).trim() || `Grupo ${showEditCompany.name}`,
        relay: normalizeCompanyRelayConfig({
          ...existingScopedRemote.relay,
          allowCompanyAdminManage: showEditCompany.remote_allow_company_admin !== false,
        }),
        machines: mergedRemoteMachines,
        updatedAt: new Date().toISOString(),
        updatedBy: 'SaaS Master',
      };

      const updatedSettings = {
        ...(showEditCompany.settings || {}),
        google_email: showEditCompany.google_email?.trim()
          ? showEditCompany.google_email.trim().toLowerCase()
          : (showEditCompany.settings?.google_email || null),
        remote_access_enabled: Boolean(showEditCompany.settings?.remote_access_enabled),
        remote_machines_config: nextRemoteMachinesConfig,
        ...(typeof showEditCompany.allowed_google_emails_text === 'string'
          ? { allowed_google_emails: parsedAllowedEmails }
          : {}),
      };

      await masterSupabase.from('companies').update({
        name: showEditCompany.name,
        plan_id: showEditCompany.plan_id,
        evolution_api_instance: selectedInst,
        email: showEditCompany.email,
        password: showEditCompany.password,
        status: showEditCompany.status,
        economic_group_id: showEditCompany.economic_group_id || null,
        settings: updatedSettings,
        current_period_end: new Date(showEditCompany.current_period_end)
      }).eq('id', companyId);

      // Sincronizar o vinculo na tabela whatsapp_instances, conversations e messages
      if (selectedInst) {
        const { data: instData } = await masterSupabase.from('whatsapp_instances')
          .select('id, settings')
          .or(`id.eq.${selectedInst},display_name.eq.${selectedInst}`)
          .maybeSingle();

        const instUuid = instData?.id || selectedInst;
        const currentSettings = instData?.settings || {};
        const updatedSettings = {
          ...currentSettings,
          chat_enabled: true,
          is_api_only: false
        };

        await masterSupabase.from('whatsapp_instances')
          .update({ 
            tenant_id: companyId,
            settings: updatedSettings
          })
          .eq('id', instUuid);

        await masterSupabase.from('conversations')
          .update({ tenant_id: companyId })
          .eq('instance_id', instUuid);
      }
    } catch (err: any) {
      console.error('Erro ao atualizar empresa:', err);
    }

    setShowEditCompany(null);
    fetchData();
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    
    await fetch(`${apiUrl}/api/v1/admin/plans`, {
      method: 'POST',
      headers: await buildEngineAuthHeaders(XPOINT_PLATFORM_ADMIN_TENANT_ID),
      body: JSON.stringify({
        name: newPlan.name,
        price: newPlan.price,
        features: {
          max_users: newPlan.max_users,
          max_connections: newPlan.max_connections
        }
      })
    });

    setShowNewPlan(false);
    setNewPlan({ name: '', price: 0, max_users: 1, max_connections: 1 });
    fetchData();
  };

  // Mock data for UI demonstrations
  const stats = [
    { label: 'Empresas Ativas', value: companies.filter(c => c.status === 'active').length.toString(), icon: Building, color: 'text-blue-500', bg: 'bg-blue-500/10' },
    { label: 'Testes (Trial)', value: companies.filter(c => c.status === 'trial').length.toString(), icon: Activity, color: 'text-orange-500', bg: 'bg-orange-500/10' },
    { label: 'Faturas Vencidas', value: '0', icon: CreditCard, color: 'text-red-500', bg: 'bg-red-500/10' },
    { label: 'Total de Planos', value: plans.length.toString(), icon: ScrollText, color: 'text-[#00a884]', bg: 'bg-[#00a884]/10' },
  ];

  return (
    <div className="flex h-[100dvh] w-screen overflow-hidden bg-[#e9edef] dark:bg-[#111b21] relative animate-in fade-in duration-300">
      {/* Sidebar Admin */}
      <aside className="w-64 flex flex-col bg-white dark:bg-[#202c33] border-r border-black/5 dark:border-white/5 z-10 shadow-lg relative">
        <div className="h-16 flex items-center px-6 border-b border-black/5 dark:border-white/5 gap-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#00a884] to-[#018b6e] flex items-center justify-center text-white shadow-md">
            <Shield size={18} />
          </div>
          <span className="font-bold tracking-tight">SaaS Master</span>
        </div>

        <nav className="flex-1 py-4 px-3 space-y-1">
          {[
            { id: 'overview', icon: LayoutDashboard, label: 'Visão Geral', path: null },
            { id: 'companies', icon: Building, label: 'Empresas', path: null },
            { id: 'economic_groups', icon: FolderTree, label: 'Grupos Econômicos', path: null },
            { id: 'plans', icon: ScrollText, label: 'Planos de Uso', path: null },
            { id: 'instances', icon: Smartphone, label: 'Gerenciador de Instâncias', path: '/instances' },
            { id: 'billing', icon: CreditCard, label: 'Faturamento', path: null },
          ].map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  if (item.path) {
                    navigate(item.path);
                  } else {
                    setActiveTab(item.id as TabType);
                  }
                }}
                className={cn(
                  "w-full flex items-center gap-3 px-3 py-2.5 rounded-xl font-medium transition-all duration-200 group relative",
                  isActive 
                    ? "bg-[#00a884]/10 text-[#00a884]" 
                    : "text-[#54656f] dark:text-[#aebac1] hover:bg-black/5 dark:hover:bg-white/5"
                )}
              >
                {isActive && <div className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 bg-[#00a884] rounded-r-full" />}
                <Icon size={20} className={cn("transition-colors", isActive ? "text-[#00a884]" : "text-[#54656f] dark:text-[#aebac1] group-hover:text-inherit")} />
                {item.label}
              </button>
            )
          })}
        </nav>

        <div className="p-4 border-t border-black/5 dark:border-white/5">
           <button 
             onClick={handleLogout}
             className="w-full flex justify-center items-center gap-2 py-2 px-4 rounded-xl text-red-500 hover:bg-red-500/10 font-semibold transition-colors"
           >
              Sair do Painel <LogOut size={18} />
           </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto p-8 animate-in fade-in duration-500">
         <header className="mb-8 flex justify-between items-center">
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Dashboard Administrativo</h1>
              <p className="text-[#54656f] dark:text-[#aebac1] text-sm mt-1">Gerencie licenças, inquilinos e assinaturas.</p>
            </div>
            
            <div className="flex items-center gap-3">
              <ThemeToggle />
              <div className="flex items-center bg-white dark:bg-[#202c33] border border-black/5 dark:border-white/10 rounded-full px-4 py-1.5 shadow-sm focus-within:ring-2 focus-within:ring-[#00a884] transition-all">
                <Search size={16} className="text-[#aebac1]" />
                <input 
                  type="text" 
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder="Buscar nome, plano, instância..." 
                  className="bg-transparent border-none outline-none text-sm ml-2 w-48 sm:w-64 dark:text-white" 
                />
                {searchTerm && (
                  <button onClick={() => setSearchTerm('')} className="p-0.5 text-gray-400 hover:text-gray-600 dark:hover:text-white rounded-full">
                    <X size={14} />
                  </button>
                )}
              </div>
            </div>
         </header>

         {activeTab === 'overview' && (
           <div className="grid grid-cols-4 gap-6 mb-8">
             {stats.map((stat, i) => (
               <div key={i} className="bg-white dark:bg-[#202c33] p-5 rounded-2xl border border-black/5 dark:border-white/5 shadow-sm hover:shadow-md transition-shadow">
                 <div className="flex justify-between items-start">
                   <div className={cn("p-2.5 rounded-xl", stat.bg)}>
                     <stat.icon size={22} className={stat.color} />
                   </div>
                 </div>
                 <div className="mt-4">
                   <span className="text-[#54656f] dark:text-[#aebac1] font-semibold text-sm">{stat.label}</span>
                   <h2 className="text-3xl font-bold mt-1 text-black dark:text-white">{stat.value}</h2>
                 </div>
               </div>
             ))}
           </div>
         )}

         {activeTab === 'companies' && (
           <div className="bg-white/80 dark:bg-[#202c33]/80 backdrop-blur-xl border border-black/5 dark:border-white/5 rounded-3xl p-6 shadow-xl relative overflow-hidden">
             <div className="absolute top-0 right-0 w-64 h-64 bg-gradient-to-br from-[#00a884]/20 to-transparent rounded-full blur-3xl -z-10 pointer-events-none" />
             <div className="flex justify-between items-center mb-6">
                <h3 className="text-lg font-bold">Empresas Gerenciadas</h3>
                <button 
                  onClick={() => setShowNewCompany(true)}
                  className="bg-[#00a884] hover:bg-[#018b6e] text-white px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-2 shadow-lg shadow-[#00a884]/30 transition-all hover:shadow-[#00a884]/40 hover:-translate-y-0.5"
                >
                  <Plus size={16} /> Nova Empresa
                </button>
             </div>
             
             {/* Main Tabela */}
             <div className="overflow-x-auto text-sm">
               {loading ? (
                 <div className="flex justify-center py-10"><Loader2 className="animate-spin text-[#00a884]" size={24} /></div>
               ) : (
               <table className="w-full text-left border-collapse">
                 <thead>
                   <tr className="border-b border-black/10 dark:border-white/10 text-[#54656f] dark:text-[#aebac1] uppercase text-xs tracking-wider">
                     <th className="font-semibold p-3">Status</th>
                     <th className="font-semibold p-3">Nome Fantasia</th>
                     <th className="font-semibold p-3">Plano</th>
                     <th className="font-semibold p-3">Vencimento</th>
                     <th className="font-semibold p-3">Instância Evolution</th>
                     <th className="font-semibold p-3 text-right">Ações</th>
                   </tr>
                 </thead>
                 <tbody className="divide-y divide-black/5 dark:divide-white/5">
                   {filteredCompanies.map(comp => (
                     <tr key={comp.id} className="hover:bg-black/5 dark:hover:bg-white/5 transition-colors group">
                       <td className="p-3">
                         {comp.status === 'active' && <span className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-green-500/10 text-green-500 rounded-full font-bold text-[11px] uppercase tracking-wide leading-none h-6"><CheckCircle2 size={12} /> Ativo</span>}
                         {comp.status === 'trial' && <span className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-orange-500/10 text-orange-500 rounded-full font-bold text-[11px] uppercase tracking-wide leading-none h-6"><Activity size={12} /> Trial</span>}
                         {comp.status === 'suspended' && <span className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-red-500/10 text-red-500 rounded-full font-bold text-[11px] uppercase tracking-wide leading-none h-6"><Lock size={12} /> Bloqueado</span>}
                       </td>
                       <td className="p-3 font-semibold">
                         <div className="flex items-center gap-2 flex-wrap">
                           <span>{comp.name}</span>
                           {isRemoteAccessEnabledForCompany(comp) && (() => {
                             const scopedCnt = getScopedCompanyRemoteConfig(comp, comp.id).machines.length;
                             return (
                               <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border border-indigo-500/25 text-[10px] font-bold">
                                 <Monitor size={10} /> Acesso Remoto{scopedCnt > 0 ? ` • ${scopedCnt} ${scopedCnt === 1 ? 'PC' : 'PCs'}` : ''}
                               </span>
                             );
                           })()}
                         </div>
                       </td>
                       <td className="p-3 font-medium text-[#54656f] dark:text-[#aebac1]">{comp.plans?.name || '---'}</td>
                       <td className="p-3 font-medium text-[#54656f] dark:text-[#aebac1]">
                         {comp.current_period_end ? new Date(comp.current_period_end).toLocaleDateString() : 'N/A'}
                       </td>
                       <td className="p-3">
                          {(() => {
                            const rawVal = comp.evolution_api_instance;
                            const matchedInst = instances.find(i => i.id === rawVal || i.display_name === rawVal || i.tenant_id === comp.id);
                            const label = matchedInst ? matchedInst.display_name : (rawVal || 'N/A');
                            const phone = matchedInst?.phone_number;
                            return (
                              <span className="inline-flex items-center gap-1.5 text-xs bg-black/5 dark:bg-white/10 px-2.5 py-1 rounded-lg font-medium text-[#54656f] dark:text-[#aebac1]">
                                <Smartphone size={13} className="text-[#00a884]" />
                                <span className="font-semibold">{label}</span>
                                {phone && <span className="text-[11px] opacity-75 font-mono">({phone})</span>}
                              </span>
                            );
                          })()}
                        </td>
                        <td className="p-3 text-right flex justify-end gap-2">
                          <button
                            onClick={() => {
                              const scopedRemote = getScopedCompanyRemoteConfig(comp, comp.id);
                              setShowEditCompany({
                                ...comp,
                                allowed_google_emails_text: Array.isArray(comp?.settings?.allowed_google_emails)
                                  ? comp.settings.allowed_google_emails.join(', ')
                                  : '',
                                remote_group_label: scopedRemote.groupLabel || `Grupo ${comp.name}`,
                                remote_machines_bulk_text: serializeCompanyMachinesToBulkText(
                                  scopedRemote.machines
                                ),
                                remote_allow_company_admin:
                                  scopedRemote.relay.allowCompanyAdminManage !== false,
                              });
                            }}
                            className="text-blue-500 hover:text-blue-600 font-semibold text-xs px-3 py-1.5 rounded-lg bg-blue-500/10 hover:bg-blue-500/20 transition-colors"
                          >
                            Editar
                          </button>
                          <button onClick={() => setShowDeleteModal({type: 'company', id: comp.id, name: comp.name})} className="text-red-500 hover:text-red-600 font-semibold text-xs px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 transition-colors">
                            <Trash2 size={16}/>
                          </button>
                        </td>
                     </tr>
                   ))}
                 </tbody>
               </table>
               )}
             </div>
           </div>
         )}
         
         {activeTab === 'economic_groups' && (
            <div className="bg-white/80 dark:bg-[#202c33]/80 backdrop-blur-xl border border-black/5 dark:border-white/5 rounded-3xl p-6 shadow-xl relative overflow-hidden">
              <div className="absolute top-0 right-0 w-64 h-64 bg-gradient-to-br from-[#00a884]/20 to-transparent rounded-full blur-3xl -z-10 pointer-events-none" />
              <div className="flex justify-between items-center mb-6">
                 <div>
                    <h3 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
                      <FolderTree className="text-[#00a884]" size={22} /> Grupos Econômicos (Holdings)
                    </h3>
                    <p className="text-sm text-[#54656f] dark:text-[#aebac1] mt-0.5">Agrupe empresas do mesmo conglomerado para gestão unificada.</p>
                 </div>
                 <button 
                   onClick={() => setShowNewGroup(true)}
                   className="bg-[#00a884] hover:bg-[#018b6e] text-white px-4 py-2.5 rounded-xl text-sm font-semibold flex items-center gap-2 shadow-lg shadow-[#00a884]/30 transition-all hover:shadow-[#00a884]/40 hover:-translate-y-0.5 cursor-pointer"
                 >
                   <Plus size={18} /> Novo Grupo
                 </button>
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                 {economicGroups.map(group => {
                   const linkedCompanies = companies.filter(c => c.economic_group_id === group.id);
                   return (
                     <div key={group.id} className="bg-white/70 dark:bg-[#111b21]/80 backdrop-blur-xl border border-black/10 dark:border-white/10 rounded-2xl p-6 flex flex-col justify-between hover:border-[#00a884]/60 transition-all duration-300 shadow-md hover:shadow-xl group relative overflow-hidden">
                        <div className="absolute top-0 right-0 w-32 h-32 bg-gradient-to-br from-[#00a884]/10 to-transparent rounded-full blur-2xl pointer-events-none group-hover:bg-[#00a884]/20 transition-all" />
                        
                        <div>
                          <div className="flex items-center justify-between mb-4">
                            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-[#00a884]/20 to-[#00a884]/5 border border-[#00a884]/20 text-[#00a884] flex items-center justify-center shadow-inner">
                              <FolderTree size={22} />
                            </div>
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#00a884]/10 text-[#00a884] rounded-full text-xs font-bold uppercase tracking-wider">
                              <Building size={12} /> {linkedCompanies.length} {linkedCompanies.length === 1 ? 'Empresa' : 'Empresas'}
                            </span>
                          </div>

                          <h4 className="font-bold text-xl text-slate-900 dark:text-white tracking-tight">{group.name}</h4>
                          
                          <div className="flex items-center gap-2 mt-2 text-sm text-[#54656f] dark:text-[#aebac1]">
                            <Mail size={14} className="text-[#00a884] shrink-0" />
                            <span className="truncate font-medium">{group.owner_email || 'Sem e-mail cadastrado'}</span>
                          </div>

                          {linkedCompanies.length > 0 && (
                            <div className="mt-4 pt-3 border-t border-black/5 dark:border-white/5 flex flex-wrap gap-1.5">
                              {linkedCompanies.map(c => (
                                <span key={c.id} className="text-[11px] bg-black/5 dark:bg-white/5 px-2 py-0.5 rounded-md font-medium text-slate-700 dark:text-slate-300">
                                  🏢 {c.name}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="mt-5 pt-4 border-t border-black/5 dark:border-white/5 flex items-center justify-between text-xs">
                          <span className="text-[#54656f] dark:text-[#aebac1] font-medium">
                            {group.created_at ? new Date(group.created_at).toLocaleDateString() : 'N/A'}
                          </span>

                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => openEditGroup(group)}
                              className="flex items-center gap-1.5 text-blue-500 hover:text-blue-600 font-semibold text-xs px-3 py-1.5 rounded-xl bg-blue-500/10 hover:bg-blue-500/20 transition-all cursor-pointer"
                            >
                              <Pencil size={13} /> Editar
                            </button>
                            <button
                              onClick={() => setShowDeleteModal({ type: 'group', id: group.id, name: group.name })}
                              className="flex items-center gap-1.5 text-red-500 hover:text-red-600 font-semibold text-xs px-3 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 transition-all cursor-pointer"
                            >
                              <Trash2 size={13} /> Excluir
                            </button>
                          </div>
                        </div>
                     </div>
                   );
                 })}
                 {economicGroups.length === 0 && (
                   <div className="col-span-full py-12 text-center text-[#54656f] dark:text-[#aebac1] font-medium bg-black/5 dark:bg-white/5 rounded-2xl border border-dashed border-black/10 dark:border-white/10">
                     Nenhum grupo econômico cadastrado. Clique em "Novo Grupo" para começar.
                   </div>
                 )}
              </div>
            </div>
         )}

         {activeTab === 'plans' && (
           <div className="bg-white dark:bg-[#202c33] border border-black/5 dark:border-white/5 rounded-2xl p-6 shadow-sm">
             <div className="flex justify-between items-center mb-6">
               <div>
                  <h3 className="text-lg font-bold">Gerenciador de Licenças</h3>
                  <p className="text-sm text-[#54656f]">Regras ativas no banco de dados.</p>
               </div>
               <button 
                  onClick={() => setShowNewPlan(true)}
                  className="bg-[#00a884] hover:bg-[#018b6e] text-white px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-2 shadow-lg shadow-[#00a884]/30 transition-all hover:shadow-[#00a884]/40 hover:-translate-y-0.5"
                >
                  <Plus size={16} /> Novo Plano
                </button>
             </div>
             
             <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {plans.map(plan => (
                  <div key={plan.id} className="border border-black/10 dark:border-white/10 rounded-2xl p-6 flex flex-col justify-between">
                     <div>
                       <h4 className="font-bold text-lg">{plan.name}</h4>
                       <p className="text-sm text-[#54656f] mt-1 mb-4">R$ {plan.price}</p>
                       <ul className="text-sm space-y-2 font-medium mb-6">
                          <li className="flex gap-2"><CheckCircle2 size={16} className="text-[#00a884]"/> Usuários: {plan.features.max_users || 1}</li>
                          <li className="flex gap-2"><CheckCircle2 size={16} className="text-[#00a884]"/> Aparelhos WS: {plan.features.max_connections || 1}</li>
                       </ul>
                     </div>
                  </div>
                ))}
             </div>
           </div>
         )}
      </main>

      {/* Modal Criar Empresa */}
      {showNewCompany && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#202c33] rounded-[2rem] w-full max-w-md shadow-2xl animate-in zoom-in-95 duration-200 flex flex-col overflow-hidden" style={{ maxHeight: 'calc(100vh - 2rem)' }}>
             <div className="flex justify-between items-center p-6 border-b border-black/5 dark:border-white/5 shrink-0">
                <h3 className="text-xl font-bold flex items-center gap-2">Nova Empresa</h3>
                <button onClick={() => setShowNewCompany(false)} className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded-full"><X size={20} /></button>
             </div>
             <div className="overflow-y-auto p-6 styled-scrollbar-none">
               <form id="form-nova-empresa" onSubmit={handleCreateCompany} className="space-y-4">
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Nome da Empresa</label>
                     <input type="text" required value={newCompany.name} onChange={e => setNewCompany({...newCompany, name: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-[#aebac1] border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]" placeholder="XPTO Ltda"/>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">E-mail de Acesso</label>
                     <input type="email" required value={newCompany.email} onChange={e => setNewCompany({...newCompany, email: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-[#aebac1] border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]" placeholder="contato@empresa.com"/>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Senha Provisória</label>
                     <input type="text" required value={newCompany.password} onChange={e => setNewCompany({...newCompany, password: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-[#aebac1] border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]" placeholder="SenhaSegura123"/>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Plano</label>
                     <select required value={newCompany.plan_id} onChange={e => setNewCompany({...newCompany, plan_id: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-[#aebac1] border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]">
                        <option value="">Selecione o plano</option>
                        {plans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                     </select>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Instância Base (Evolution / WhatsApp)</label>
                     <select value={newCompany.instance} onChange={e => setNewCompany({...newCompany, instance: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-[#aebac1] border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]">
                        <option value="">🚫 Nenhuma (Sem Instância)</option>
                        {instances.map(inst => (
                          <option key={inst.id} value={inst.id}>
                            📱 {inst.display_name} {inst.phone_number ? `(${inst.phone_number})` : ''}
                          </option>
                        ))}
                     </select>
                  </div>
                  <RemoteAccessToggleSection
                    enabled={Boolean(newCompany.remote_access_enabled)}
                    onToggle={(next) => setNewCompany({ ...newCompany, remote_access_enabled: next })}
                    companyName={newCompany.name}
                    groupLabel={newCompany.remote_group_label}
                    onGroupLabelChange={(next) =>
                      setNewCompany({ ...newCompany, remote_group_label: next })
                    }
                    machinesBulkText={newCompany.remote_machines_bulk_text}
                    onMachinesBulkTextChange={(next) =>
                      setNewCompany({ ...newCompany, remote_machines_bulk_text: next })
                    }
                    allowCompanyAdminManage={newCompany.remote_allow_company_admin}
                    onAllowCompanyAdminManageChange={(next) =>
                      setNewCompany({ ...newCompany, remote_allow_company_admin: next })
                    }
                  />
               </form>
             </div>
             <div className="p-6 border-t border-black/5 dark:border-white/5 shrink-0 bg-white/50 dark:bg-[#202c33]/50">
               <button type="submit" form="form-nova-empresa" disabled={loading} className="w-full bg-[#00a884] hover:bg-[#018b6e] text-white font-bold py-3 rounded-xl disabled:opacity-50 flex justify-center">{loading ? <Loader2 className="animate-spin" /> : 'Cadastrar Franquia'}</button>
             </div>
          </div>
        </div>
      )}

      {/* Modal Editar Empresa */}
      {showEditCompany && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#202c33] rounded-[2rem] w-full max-w-md shadow-2xl animate-in zoom-in-95 duration-200 flex flex-col overflow-hidden" style={{ maxHeight: 'calc(100vh - 2rem)' }}>
             <div className="flex justify-between items-center p-6 border-b border-black/5 dark:border-white/5 shrink-0">
                <h3 className="text-xl font-bold flex items-center gap-2">Editar Empresa</h3>
                <button onClick={() => setShowEditCompany(null)} className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded-full text-slate-500 dark:text-slate-300"><X size={20} /></button>
             </div>
             <div className="overflow-y-auto p-6 styled-scrollbar-none">
               <form id="form-editar-empresa" onSubmit={handleUpdateCompany} className="space-y-4">
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Nome da Empresa</label>
                     <input type="text" required value={showEditCompany.name} onChange={e => setShowEditCompany({...showEditCompany, name: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]"/>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">E-mail de Acesso</label>
                     <input type="email" required value={showEditCompany.email || ''} onChange={e => setShowEditCompany({...showEditCompany, email: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-[#aebac1] border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]" placeholder="contato@empresa.com"/>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Senha de Acesso</label>
                     <input type="text" required value={showEditCompany.password || ''} onChange={e => setShowEditCompany({...showEditCompany, password: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-[#aebac1] border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]" placeholder="Nova Senha"/>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Status</label>
                     <select required value={showEditCompany.status} onChange={e => setShowEditCompany({...showEditCompany, status: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]">
                        <option value="active">Ativo</option>
                        <option value="trial">Trial</option>
                        <option value="suspended">Suspenso (Bloqueado)</option>
                     </select>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Plano</label>
                     <select required value={showEditCompany.plan_id} onChange={e => setShowEditCompany({...showEditCompany, plan_id: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]">
                        {plans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                     </select>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Data de Vencimento</label>
                     <input 
                        type="date" 
                        required 
                        value={showEditCompany.current_period_end ? new Date(showEditCompany.current_period_end).toISOString().split('T')[0] : ''} 
                        onChange={e => setShowEditCompany({...showEditCompany, current_period_end: e.target.value})} 
                        className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884] text-slate-700 dark:[color-scheme:dark]"
                      />
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Instância Base (Evolution / WhatsApp)</label>
                     <select value={showEditCompany.evolution_api_instance || ''} onChange={e => setShowEditCompany({...showEditCompany, evolution_api_instance: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]">
                        <option value="">🚫 Nenhuma (Desassociar / Sem Instância)</option>
                        {instances.map(inst => (
                          <option key={inst.id} value={inst.id}>
                            📱 {inst.display_name} {inst.phone_number ? `(${inst.phone_number})` : ''}
                          </option>
                        ))}
                     </select>
                  </div>
                  <RemoteAccessToggleSection
                    enabled={Boolean(showEditCompany?.settings?.remote_access_enabled)}
                    onToggle={(next) =>
                      setShowEditCompany({
                        ...showEditCompany,
                        settings: {
                          ...(showEditCompany?.settings || {}),
                          remote_access_enabled: next,
                        },
                      })
                    }
                    companyName={showEditCompany?.name}
                    groupLabel={showEditCompany?.remote_group_label ?? ''}
                    onGroupLabelChange={(next) =>
                      setShowEditCompany({
                        ...showEditCompany,
                        remote_group_label: next,
                      })
                    }
                    machinesBulkText={showEditCompany?.remote_machines_bulk_text ?? ''}
                    onMachinesBulkTextChange={(next) =>
                      setShowEditCompany({
                        ...showEditCompany,
                        remote_machines_bulk_text: next,
                      })
                    }
                    allowCompanyAdminManage={showEditCompany?.remote_allow_company_admin !== false}
                    onAllowCompanyAdminManageChange={(next) =>
                      setShowEditCompany({
                        ...showEditCompany,
                        remote_allow_company_admin: next,
                      })
                    }
                  />
               </form>
             </div>
             <div className="p-6 border-t border-black/5 dark:border-white/5 shrink-0 bg-white/50 dark:bg-[#202c33]/50">
               <button type="submit" form="form-editar-empresa" disabled={loading} className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-3 rounded-xl disabled:opacity-50 flex justify-center">{loading ? <Loader2 className="animate-spin" /> : 'Salvar Alterações'}</button>
             </div>
          </div>
        </div>
      )}

      {/* Modal Criar Plano */}
      {showNewPlan && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#202c33] rounded-[2rem] w-full max-w-md shadow-2xl animate-in zoom-in-95 duration-200 flex flex-col overflow-hidden" style={{ maxHeight: 'calc(100vh - 2rem)' }}>
             <div className="flex justify-between items-center p-6 border-b border-black/5 dark:border-white/5 shrink-0">
                <h3 className="text-xl font-bold flex items-center gap-2">Criar Novo Plano</h3>
                <button onClick={() => setShowNewPlan(false)} className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded-full text-slate-500 dark:text-slate-300"><X size={20} /></button>
             </div>
             <div className="overflow-y-auto p-6 styled-scrollbar-none">
               <form id="form-novo-plano" onSubmit={handleCreatePlan} className="space-y-4">
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Nome do Plano</label>
                     <input type="text" required value={newPlan.name} onChange={e => setNewPlan({...newPlan, name: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]" placeholder="Ex: Plano Master"/>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Mensalidade (R$)</label>
                     <BrlCurrencyInput required valueReais={newPlan.price} onChangeReais={val => setNewPlan({...newPlan, price: val})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]"/>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                       <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Qtd. Usuários</label>
                       <input type="number" min="1" required value={newPlan.max_users} onChange={e => setNewPlan({...newPlan, max_users: Number(e.target.value)})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]"/>
                    </div>
                    <div>
                       <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Aparelhos WS</label>
                       <input type="number" min="1" required value={newPlan.max_connections} onChange={e => setNewPlan({...newPlan, max_connections: Number(e.target.value)})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]"/>
                    </div>
                  </div>
               </form>
             </div>
             <div className="p-6 border-t border-black/5 dark:border-white/5 shrink-0 bg-white/50 dark:bg-[#202c33]/50">
               <button type="submit" form="form-novo-plano" disabled={loading} className="w-full bg-[#00a884] hover:bg-[#018b6e] text-white font-bold py-3 rounded-xl disabled:opacity-50 flex justify-center">{loading ? <Loader2 className="animate-spin" /> : 'Salvar Novo Plano'}</button>
             </div>
          </div>
        </div>
      )}
      {/* Modal Confirmar Exclusão */}
      {showDeleteModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md z-[100] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#202c33] rounded-3xl w-full max-w-md p-8 shadow-2xl animate-in zoom-in-95 duration-200 border border-red-500/20">
             <div className="w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-6 text-red-500">
               <AlertTriangle size={32} />
             </div>
             <h3 className="text-2xl font-bold text-center mb-2">Excluir {showDeleteModal.type === 'company' ? 'Empresa' : 'Grupo Econômico'}</h3>
             <p className="text-center text-[#54656f] dark:text-[#aebac1] mb-6 text-sm leading-relaxed">
               Esta ação é <b className="text-red-500">irreversível</b>. Ao confirmar, todos os dados associados a <b>{showDeleteModal.name}</b> serão permanentemente removidos.
             </p>
             <form onSubmit={handleDelete} className="space-y-4">
                <div>
                   <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Digite "{showDeleteModal.name}" para confirmar</label>
                   <input type="text" required value={deleteConfirmText} onChange={e => setDeleteConfirmText(e.target.value)} className="w-full mt-2 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border-2 border-transparent rounded-xl px-4 py-3 outline-none focus:border-red-500 transition-colors text-center font-bold" placeholder={showDeleteModal.name}/>
                </div>
                <div className="flex gap-3 pt-2">
                   <button type="button" onClick={() => {setShowDeleteModal(null); setDeleteConfirmText('');}} className="flex-1 bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 text-slate-700 dark:text-slate-300 font-bold py-3 rounded-xl transition-colors">Cancelar</button>
                   <button type="submit" disabled={loading || deleteConfirmText !== showDeleteModal.name} className="flex-1 bg-red-500 hover:bg-red-600 text-white font-bold py-3 rounded-xl disabled:opacity-50 flex justify-center items-center gap-2 transition-colors">{loading ? <Loader2 className="animate-spin" /> : <><Trash2 size={18}/> Excluir Agora</>}</button>
                </div>
             </form>
          </div>
        </div>
      )}

      {/* Modal Criar Grupo */}
      {showNewGroup && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#202c33] rounded-3xl w-full max-w-md p-6 shadow-2xl animate-in zoom-in-95 duration-200">
             <div className="flex justify-between items-center mb-6">
                <h3 className="text-xl font-bold flex items-center gap-2"><FolderTree className="text-[#00a884]"/> Novo Grupo Econômico</h3>
                <button onClick={() => setShowNewGroup(false)} className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded-full text-slate-500 dark:text-slate-300"><X size={20} /></button>
             </div>
             <form onSubmit={handleCreateGroup} className="space-y-4">
                <div>
                   <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">Nome da Holding / Grupo</label>
                   <input type="text" required value={newGroup.name} onChange={e => setNewGroup({...newGroup, name: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]" placeholder="Ex: Grupo Master S/A"/>
                </div>
                <div>
                   <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider">E-mail de Contato (Proprietário)</label>
                   <input type="email" required value={newGroup.owner_email} onChange={e => setNewGroup({...newGroup, owner_email: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884]" placeholder="ceo@grupomaster.com"/>
                </div>

                <div>
                   <label className="text-xs font-semibold text-[#54656f] dark:text-[#aebac1] uppercase tracking-wider mb-2 block">Empresas Pertencentes a este Grupo</label>
                   <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1 border border-black/10 dark:border-white/10 rounded-xl p-2.5 bg-[#f0f2f5]/50 dark:bg-[#111b21]/50">
                      {companies.map(c => {
                         const isChecked = newGroupCompanyIds.includes(c.id);
                         const isOtherGroup = c.economic_group_id;
                         const otherGroupObj = isOtherGroup ? economicGroups.find(g => g.id === c.economic_group_id) : null;
                         return (
                            <label key={c.id} className="flex items-center justify-between p-2 rounded-lg hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer text-xs">
                               <div className="flex items-center gap-2.5">
                                  <input
                                     type="checkbox"
                                     checked={isChecked}
                                     onChange={(e) => {
                                        if (e.target.checked) {
                                           setNewGroupCompanyIds(prev => [...prev, c.id]);
                                        } else {
                                           setNewGroupCompanyIds(prev => prev.filter(id => id !== c.id));
                                        }
                                     }}
                                     className="w-4 h-4 rounded text-[#00a884] focus:ring-[#00a884] accent-[#00a884]"
                                  />
                                  <span className="font-semibold text-slate-800 dark:text-slate-200">{c.name}</span>
                               </div>
                               {isOtherGroup && (
                                  <span className="text-[10px] bg-orange-500/10 text-orange-500 px-1.5 py-0.5 rounded font-medium">
                                     Em: {otherGroupObj?.name || 'Outro Grupo'}
                                  </span>
                               )}
                            </label>
                         );
                      })}
                      {companies.length === 0 && <p className="text-xs text-slate-400 p-1">Nenhuma empresa cadastrada.</p>}
                   </div>
                </div>

                <button type="submit" disabled={loading} className="w-full mt-4 bg-[#00a884] hover:bg-[#018b6e] text-white font-bold py-3 rounded-xl disabled:opacity-50 flex justify-center">{loading ? <Loader2 className="animate-spin" /> : 'Criar Grupo'}</button>
             </form>
          </div>
        </div>
      )}

      {/* Modal Editar Grupo Econômico */}
      {showEditGroup && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#202c33] rounded-[2rem] w-full max-w-md shadow-2xl animate-in zoom-in-95 duration-200 flex flex-col overflow-hidden" style={{ maxHeight: 'calc(100vh - 2rem)' }}>
             <div className="flex justify-between items-center p-6 border-b border-black/5 dark:border-white/5 shrink-0">
                <h3 className="text-xl font-bold flex items-center gap-2 text-slate-900 dark:text-white">
                  <FolderTree size={22} className="text-[#00a884]" /> Editar Grupo Econômico
                </h3>
                <button onClick={() => setShowEditGroup(null)} className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded-full text-slate-500 dark:text-slate-300"><X size={20} /></button>
             </div>
             <div className="p-6 overflow-y-auto styled-scrollbar-none">
               <form id="form-editar-grupo" onSubmit={handleUpdateGroup} className="space-y-4">
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] dark:text-[#aebac1] uppercase tracking-wider">Nome do Grupo (Holding)</label>
                     <input type="text" required value={showEditGroup.name} onChange={e => setShowEditGroup({...showEditGroup, name: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884] font-medium" placeholder="Ex: Grupo X-Point Holding"/>
                  </div>
                  <div>
                     <label className="text-xs font-semibold text-[#54656f] dark:text-[#aebac1] uppercase tracking-wider">E-mail do Proprietário / Responsável</label>
                     <input type="email" value={showEditGroup.owner_email || ''} onChange={e => setShowEditGroup({...showEditGroup, owner_email: e.target.value})} className="w-full mt-1 bg-[#f0f2f5] dark:bg-[#111b21] dark:text-white border border-transparent rounded-xl px-4 py-3 outline-none focus:border-[#00a884] font-medium" placeholder="responsavel@holding.com"/>
                  </div>

                  <div>
                     <label className="text-xs font-semibold text-[#54656f] dark:text-[#aebac1] uppercase tracking-wider mb-2 block">Empresas Pertencentes a este Grupo</label>
                     <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1 border border-black/10 dark:border-white/10 rounded-xl p-2.5 bg-[#f0f2f5]/50 dark:bg-[#111b21]/50">
                        {companies.map(c => {
                           const isChecked = editGroupCompanyIds.includes(c.id);
                           const isOtherGroup = c.economic_group_id && c.economic_group_id !== showEditGroup.id;
                           const otherGroupObj = isOtherGroup ? economicGroups.find(g => g.id === c.economic_group_id) : null;
                           return (
                              <label key={c.id} className="flex items-center justify-between p-2 rounded-lg hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer text-xs">
                                 <div className="flex items-center gap-2.5">
                                    <input
                                       type="checkbox"
                                       checked={isChecked}
                                       onChange={(e) => {
                                          if (e.target.checked) {
                                             setEditGroupCompanyIds(prev => [...prev, c.id]);
                                          } else {
                                             setEditGroupCompanyIds(prev => prev.filter(id => id !== c.id));
                                          }
                                       }}
                                       className="w-4 h-4 rounded text-[#00a884] focus:ring-[#00a884] accent-[#00a884]"
                                    />
                                    <span className="font-semibold text-slate-800 dark:text-slate-200">{c.name}</span>
                                 </div>
                                 {isOtherGroup && (
                                    <span className="text-[10px] bg-orange-500/10 text-orange-500 px-1.5 py-0.5 rounded font-medium">
                                       Em: {otherGroupObj?.name || 'Outro Grupo'}
                                    </span>
                                 )}
                              </label>
                           );
                        })}
                        {companies.length === 0 && <p className="text-xs text-slate-400 p-1">Nenhuma empresa cadastrada.</p>}
                     </div>
                  </div>
               </form>
             </div>
             <div className="p-6 border-t border-black/5 dark:border-white/5 shrink-0 bg-white/50 dark:bg-[#202c33]/50 flex gap-3">
               <button type="button" onClick={() => setShowEditGroup(null)} className="w-1/2 py-3 rounded-xl font-bold border border-black/10 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/5 transition-colors">Cancelar</button>
               <button type="submit" form="form-editar-grupo" disabled={loading} className="w-1/2 bg-[#00a884] hover:bg-[#018b6e] text-white font-bold py-3 rounded-xl disabled:opacity-50 flex justify-center items-center gap-2 transition-all shadow-lg shadow-[#00a884]/30">{loading ? <Loader2 className="animate-spin" size={18} /> : 'Salvar Alterações'}</button>
             </div>
          </div>
        </div>
      )}
    </div>
  );
}
