import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { supabaseAuth, setDataSession, clearDataSession } from './lib/supabase';
import { cancelInitRetries } from './lib/initRetry';
import { useAuthStore } from './store/authStore';
import { useProfessionalsStore } from './store/professionalsStore';
import { useClientsStore } from './store/clientsStore';
import { useDemandsStore } from './store/demandsStore';
import { useFinancialStore } from './store/financialStore';
import { useLeadsStore } from './store/leadsStore';
import { useCalendarStore } from './store/calendarStore';
import { useCompaniesStore } from './store/companiesStore';
import { useApprovalsStore } from './store/approvalsStore';
import { useCompanySettingsStore, DEFAULT_KANBAN_STAGES } from './store/companySettingsStore';
import { Layout } from './components/layout/Layout';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Professionals } from './pages/Professionals';
import { Clients } from './pages/Clients';
import { Demands } from './pages/Demands';
import { Kanban } from './pages/Kanban';
import { Financial } from './pages/Financial';
import { Reports } from './pages/Reports';
import { Settings } from './pages/Settings';
import { Leads } from './pages/Leads';
import { Forms } from './pages/Forms';
import { Ads } from './pages/Ads';
import { useFormsStore } from './store/formsStore';
import { useLeadBoardsStore } from './store/leadBoardsStore';
import { Calendar } from './pages/Calendar';
import { Master } from './pages/Master';
import { ApprovalPage } from './pages/ApprovalPage';
import { Drive } from './pages/Drive';
import { MetaCallback } from './pages/MetaCallback';
import { Privacidade } from './pages/legal/Privacidade';
import { Termos } from './pages/legal/Termos';
import { ExclusaoDados } from './pages/legal/ExclusaoDados';

const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { currentUser } = useAuthStore();
  if (!currentUser) return <Navigate to="/login" replace />;
  return <>{children}</>;
};

// Agency routes: super admin has no company_id and should not see agency pages
const AgencyRoute = ({ children }: { children: React.ReactNode }) => {
  const { currentUser } = useAuthStore();
  if (!currentUser) return <Navigate to="/login" replace />;
  if (currentUser.isSuperAdmin) return <Navigate to="/master" replace />;
  return <>{children}</>;
};

const MasterRoute = ({ children }: { children: React.ReactNode }) => {
  const { currentUser } = useAuthStore();
  if (!currentUser?.isSuperAdmin) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
};

function App() {
  const { currentUser, initialized, initAuth } = useAuthStore();
  const { init: initProfessionals } = useProfessionalsStore();
  const { init: initClients } = useClientsStore();
  const { init: initDemands } = useDemandsStore();
  const { init: initFinancial } = useFinancialStore();
  const { init: initLeads } = useLeadsStore();
  const { init: initCalendar } = useCalendarStore();
  const { init: initCompanies } = useCompaniesStore();
  const { init: initApprovals } = useApprovalsStore();
  const { init: initCompanySettings } = useCompanySettingsStore();

  useEffect(() => {
    // Timeout fallback: never stay stuck loading more than 6s
    const timeout = setTimeout(() => {
      useAuthStore.setState({ initialized: true, loading: false });
    }, 6000);

    const initAllStores = async () => {
      const me = useAuthStore.getState().currentUser;
      // Super admin only needs the companies store — they have no company_id so
      // data stores would fail RLS and show error banners unnecessarily.
      if (me?.isSuperAdmin) {
        await initCompanies().catch(e => console.error('[init.companies]', e));
      } else {
        // allSettled: a falha de um store (ex: tabela nova ainda sem migração)
        // NUNCA impede os demais de carregar. Antes, um init com erro derrubava
        // todo o carregamento e a tela ficava sem dados.
        await Promise.allSettled([
          initProfessionals(), initClients(), initDemands(), initFinancial(),
          initLeads(), initCalendar(), initApprovals(), initCompanySettings(),
          useLeadBoardsStore.getState().init(),
        ]);
      }
      useAuthStore.getState().loadUsers();
    };

    // Tracks whether stores are loaded for the current session.
    // Reset to false on every SIGNED_OUT so the next SIGNED_IN reloads fresh.
    let storesLoaded = false;

    const doInitAllStores = async () => {
      if (storesLoaded) return;
      storesLoaded = true;
      await initAllStores();
    };

    initAuth().then(() => {
      // If initAuth found an existing session, load all stores immediately
      if (useAuthStore.getState().currentUser) doInitAllStores();
    }).finally(() => clearTimeout(timeout));

    const clearAllStores = () => {
      useLeadsStore.setState({ leads: [], dbError: null });
      useFormsStore.setState({ forms: [], stats: {}, companySlug: null, loaded: false, error: null });
      useLeadBoardsStore.setState({ boards: [], stages: [], tags: [], loaded: false, error: null });
      useProfessionalsStore.setState({ professionals: [] });
      useClientsStore.setState({ clients: [] });
      useDemandsStore.setState({ demands: [] });
      useFinancialStore.setState({ movements: [] });
      useCalendarStore.setState({ events: [] });
      useApprovalsStore.setState({ approvals: [] });
      useAuthStore.setState({ users: [] });
      useCompanySettingsStore.setState({
        googleClientId: '', googleAccessToken: null, googleTokenExpiry: null,
        whatsappProvider: 'crm',
        metaAccessToken: '', metaPhoneNumberId: '', metaTemplateName: 'nova_demanda',
        metaLeadsPageId: '', metaLeadsPageToken: '', metaLeadsVerifyToken: '',
        crmApiKey: '', crmEndpointUrl: '', siteWebhookSecret: '',
        agencyName: '', approvalNotifyPhone: '',
        kanbanStages: DEFAULT_KANBAN_STAGES,
      });
    };

    const handleAuthEvent = async (event: string, session: import('@supabase/supabase-js').Session | null) => {
      if (event === 'SIGNED_IN') {
        // Ignore events with no session (malformed / teardown edge cases).
        if (!session?.user) return;

        // Capture previous user BEFORE syncing — detects account switches even when
        // SIGNED_OUT didn't fire (Supabase v2 fires SIGNED_IN directly on signInWithPassword
        // without a preceding SIGNED_OUT when the user switches accounts).
        const prevUserId = useAuthStore.getState().currentUser?.id ?? null;
        const newUserId = session.user.id;
        const userChanged = prevUserId !== null && prevUserId !== newUserId;

        useAuthStore.getState().syncSession(session.user);
        if (session) await setDataSession(session.access_token, session.refresh_token);

        if (!storesLoaded || userChanged) {
          // Clear previous user's data immediately when switching accounts
          if (userChanged) clearAllStores();
          storesLoaded = true;
          await initAllStores();
        }
      }
      if (event === 'TOKEN_REFRESHED') {
        // Only sync the new token — stores are already loaded, no need to reinitialize.
        // Skip when no user is logged in: a late refresh racing with logout must
        // not resurrect the session.
        if (session?.user && useAuthStore.getState().currentUser) {
          useAuthStore.getState().syncSession(session.user);
          await setDataSession(session.access_token, session.refresh_token);
        }
      }
      if (event === 'SIGNED_OUT') {
        storesLoaded = false;
        cancelInitRetries();
        await clearDataSession();
        clearAllStores();
        useAuthStore.setState({ currentUser: null });
      }
    };

    const { data: { subscription } } = supabaseAuth.auth.onAuthStateChange((event, session) => {
      // REGRA CRÍTICA: nada de await direto aqui. O callback do
      // onAuthStateChange roda DENTRO do lock de auth do supabase-js;
      // aguardar uma query (que precisa do mesmo lock) causava deadlock —
      // o sistema ficava logado porém com tudo zerado após atualizações.
      // setTimeout(0) tira o trabalho de dentro do lock.
      setTimeout(() => { void handleAuthEvent(event, session); }, 0);
    });
    return () => {
      subscription.unsubscribe();
      clearTimeout(timeout);
    };
  }, []);

  if (!initialized) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-center">
          <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-sm text-slate-500">Carregando...</p>
        </div>
      </div>
    );
  }

  return (
    <BrowserRouter>
      <Routes>
        {/* Público — aprovação do cliente, sem login */}
        <Route path="/aprovar/:token" element={<ApprovalPage />} />
        {/* Público — páginas exigidas pela Meta (sem login) */}
        <Route path="/privacidade" element={<Privacidade />} />
        <Route path="/termos" element={<Termos />} />
        <Route path="/exclusao-de-dados" element={<ExclusaoDados />} />
        {/* Retorno do "Conectar com Facebook" (precisa estar logado, fora do layout) */}
        <Route path="/meta/callback" element={<AgencyRoute><MetaCallback /></AgencyRoute>} />
        <Route path="/login" element={currentUser ? (currentUser.isSuperAdmin ? <Navigate to="/master" replace /> : <Navigate to="/dashboard" replace />) : <Login />} />
        <Route path="/" element={<ProtectedRoute><Layout /></ProtectedRoute>}>
          <Route index element={currentUser?.isSuperAdmin ? <Navigate to="/master" replace /> : <Navigate to="/dashboard" replace />} />
          <Route path="dashboard"    element={<AgencyRoute><Dashboard /></AgencyRoute>} />
          <Route path="clients"      element={<AgencyRoute><Clients /></AgencyRoute>} />
          <Route path="professionals" element={<AgencyRoute><Professionals /></AgencyRoute>} />
          <Route path="demands"      element={<Navigate to="/kanban" replace />} />
          <Route path="kanban"       element={<AgencyRoute><Kanban /></AgencyRoute>} />
          <Route path="financial"    element={<AgencyRoute><Financial /></AgencyRoute>} />
          <Route path="leads"        element={<AgencyRoute><Leads /></AgencyRoute>} />
          <Route path="forms"        element={<AgencyRoute><Forms /></AgencyRoute>} />
          <Route path="forms/:id"    element={<AgencyRoute><Forms /></AgencyRoute>} />
          <Route path="ads"          element={<AgencyRoute><Ads /></AgencyRoute>} />
          <Route path="calendar"     element={<AgencyRoute><Calendar /></AgencyRoute>} />
          <Route path="social"       element={<Navigate to="/kanban" replace />} />
          <Route path="drive"        element={<AgencyRoute><Drive /></AgencyRoute>} />
          <Route path="reports"      element={<AgencyRoute><Reports /></AgencyRoute>} />
          <Route path="settings"     element={<AgencyRoute><Settings /></AgencyRoute>} />
          <Route path="master"       element={<MasterRoute><Master /></MasterRoute>} />
        </Route>
        <Route path="*" element={currentUser?.isSuperAdmin ? <Navigate to="/master" replace /> : <Navigate to="/dashboard" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
