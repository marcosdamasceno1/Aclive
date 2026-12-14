import type { Professional, User } from '../types';

/** Quem pode ter compromissos no Calendário: usuários e profissionais cadastrados. */
export interface AgendaPerson { id: string; name: string; detail: string }

const ROLE: Record<string, string> = { admin: 'Administrador', manager: 'Gestor', professional: 'Profissional', financial: 'Financeiro' };

/**
 * Usuários ativos + profissionais ativos que não têm login nesta conta.
 * Profissional com login aparece uma vez só (como usuário).
 */
export const agendaPeople = (users: User[], professionals: Professional[]): AgendaPerson[] => {
  const active = users.filter(u => u.active !== false);
  const ids = new Set(active.map(u => u.id));
  const linked = new Set(users.map(u => u.professionalId).filter(Boolean));
  return [
    ...active.map(u => ({ id: u.id, name: u.name, detail: ROLE[u.role] ?? u.role })),
    ...professionals
      .filter(p => p.status !== 'inactive' && !(p.userId && ids.has(p.userId)) && !linked.has(p.id))
      .map(p => ({ id: p.id, name: p.name, detail: 'Profissional (sem login)' })),
  ].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
};
