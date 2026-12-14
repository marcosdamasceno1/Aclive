export type UserRole = 'admin' | 'manager' | 'professional' | 'financial';

export type ProfessionType =
  | 'editor_video'
  | 'designer'
  | 'social_media'
  | 'traffic_manager'
  | 'copywriter'
  | 'account_manager'
  | 'financial'
  | 'manager'
  | 'other';

export type TaskType =
  | 'video'
  | 'art'
  | 'copy'
  | 'traffic'
  | 'meeting'
  | 'planning'
  | 'editing'
  | 'review'
  | 'posting'
  | 'other';

export type KanbanStatus = string;

export interface KanbanStage {
  id: string;
  label: string;
  icon: string;
  color: string;
  triggersFinancial?: boolean;
  isTerminal?: boolean;
}

export type Priority = 'low' | 'medium' | 'high' | 'urgent';

export type ClientStatus = 'active' | 'inactive' | 'prospect';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  professionalId?: string;
  active?: boolean;
  permissions?: string[];
  createdAt: string;
  companyId?: string;
  isSuperAdmin?: boolean;
}

export interface Professional {
  id: string;
  name: string;
  profession: ProfessionType;
  email: string;
  phone: string;
  pixKey: string;
  defaultValues: Partial<Record<TaskType, number>>;
  status: 'active' | 'inactive';
  createdAt: string;
  userId?: string;
}

export interface Client {
  id: string;
  companyName: string;
  contactName: string;
  phone: string;
  email: string;
  plan: string;
  notes: string;
  status: ClientStatus;
  createdAt: string;
}

export interface Comment {
  id: string;
  authorId: string;
  authorName: string;
  text: string;
  createdAt: string;
}

export interface Demand {
  id: string;
  clientId: string;
  title: string;
  description: string;
  taskType: TaskType;
  professionalId: string;
  deadline: string;
  priority: Priority;
  value: number;
  status: KanbanStatus;
  comments: Comment[];
  createdAt: string;
  completedAt?: string;
  financialRegistered: boolean;
  createdBy: string;
}

export interface FinancialMovement {
  id: string;
  professionalId: string;
  demandId: string;
  demandTitle: string;
  clientId: string;
  clientName: string;
  value: number;
  type: 'credit' | 'debit' | 'income' | 'expense';
  status: 'pending' | 'paid';
  completedAt: string;
  paidAt?: string;
  paidBy?: string;
  notes?: string;
  category?: string;
}

export type LeadStatus = 'new' | 'contacted' | 'proposal' | 'client' | 'lost';

export interface Lead {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  website?: string;
  address?: string;
  city?: string;
  rating?: number;
  reviewCount?: number;
  category?: string;
  status: LeadStatus;
  notes?: string;
  source: 'apify' | 'manual' | 'meta' | 'website' | 'form';
  createdAt: string;
  convertedClientId?: string;
  /** Janela (kanban) e etapa na aba Leads; vazio = janela padrão pela origem */
  boardId?: string | null;
  stageId?: string | null;
  tagIds?: string[];
  formId?: string | null;
  /** Respostas do formulário, já legíveis */
  answers?: { question: string; answer: string }[] | null;
  /** UTMs, fbclid, gclid, página de origem e resultado */
  tracking?: Record<string, string> | null;
}

// Aprovação de vídeo/legenda por link público (cliente aprova sem login)
export type ApprovalStatus = 'pending' | 'approved' | 'changes';

export interface CaptionOption { id: string; text: string; }

export interface Approval {
  id: string;
  demandId?: string;
  token: string;
  title: string;
  agencyName?: string;
  videoUrl?: string;
  notifyPhone?: string;
  videoStatus: ApprovalStatus;
  videoFeedback?: string;
  captions: CaptionOption[];
  captionChoice?: string;       // id da legenda escolhida pelo cliente
  captionStatus: ApprovalStatus;
  captionFeedback?: string;
  createdAt: string;
  updatedAt?: string;
  decidedAt?: string;
}

export interface CalendarEvent {
  id: string;
  title: string;
  description?: string;
  date: string;           // 'YYYY-MM-DD'
  endDate?: string;       // 'YYYY-MM-DD'
  color: string;          // 'blue' | 'green' | 'orange' | 'red' | 'purple' | 'pink'
  createdBy: string;
  createdByName: string;
  assignedTo: string;     // 'all' | user_id
  assignedToName: string;
  priority: Priority;
  createdAt: string;
  /** Horário 'HH:MM' (vazio = dia inteiro) */
  startTime?: string | null;
  endTime?: string | null;
  /** Lead que agendou pelo formulário */
  leadId?: string | null;
  source?: string | null;
}

export interface AuditLog {
  id: string;
  entityType: 'demand' | 'financial' | 'professional' | 'client';
  entityId: string;
  action: string;
  oldValue?: string;
  newValue?: string;
  userId: string;
  userName: string;
  createdAt: string;
}

export interface Company {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  plan: string;
  active: boolean;
  createdAt: string;
  apifyMonthlyLimit?: number | null; // null/undefined = usa o padrão do backend
}

export interface SocialAccount {
  id: string;
  companyId?: string;
  username: string;
  platform: 'instagram';
  avatarColor: string; // tailwind color name like 'pink', 'purple', 'blue'
  active: boolean;
  createdAt: string;
}

export type PostStatus = 'scheduled' | 'published' | 'cancelled';

export interface ScheduledPost {
  id: string;
  companyId?: string;
  accountId: string;
  caption: string;
  hashtags: string;
  imageUrl?: string;
  scheduledAt: string; // ISO datetime string
  status: PostStatus;
  notifyWhatsapp: boolean;
  notifyPhone?: string;
  notifiedAt?: string;
  createdBy: string;
  createdAt: string;
}
