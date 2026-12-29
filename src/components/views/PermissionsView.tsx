import { useState } from 'react';
import { ChevronDown, Database, Lock, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import {
  DATA_TIER_LABELS,
  ROLE_LABELS,
  WORKSPACE_ROLE_LABELS,
  type RolePolicyConfig,
  type ServerAuthSession,
  type UserProfileRecord,
  type UserRole,
  type WorkspaceMemberRecord,
  type WorkspaceRole,
  type WorkspaceSummary,
} from '../../types';

interface PermissionsViewProps {
  workspace: WorkspaceSummary | null;
  trueRole: UserRole;
  trueWorkspaceRole: WorkspaceRole;
  effectiveRole: UserRole;
  isSignedIn: boolean;
  isPlatformAdmin: boolean;
  serverSession: ServerAuthSession | null;
  policies: Record<'analyst' | 'viewer', RolePolicyConfig>;
  onUpdatePolicy: (policy: RolePolicyConfig) => void;
  members: WorkspaceMemberRecord[];
  platformUsers: UserProfileRecord[];
  onAddMember: (member: {
    userId: string;
    email: string;
    displayName: string;
    department: string;
    role: Exclude<WorkspaceRole, 'owner'>;
    canExport: boolean;
  }) => void;
  onUpdateMember: (
    uid: string,
    role: Exclude<WorkspaceRole, 'owner'>,
    canExport: boolean,
    department: string,
    displayName: string,
  ) => void;
  onRemoveMember: (uid: string, displayName: string) => void;
  onSyncTieredData: () => void;
  tierSyncing: boolean;
  previewRole: UserRole;
  onChangePreviewRole: (role: UserRole) => void;
}

const SENSITIVE_FIELDS = [
  { key: 'revenue', label: '交易额 (revenue)' },
  { key: 'avgOrderValue', label: '客单价 (avgOrderValue)' },
  { key: 'arpu', label: '用户 ARPU (arpu)' },
  { key: 'customerTag', label: '客户标识 (customerTag)' },
];

const TIER_SPEC = [
  {
    tier: 'public' as const,
    businessScope: '全员公开运营层',
    collection: 'datasets/{source}/public',
    fields: '订单量、转化率、退款率、QPS、P99 延迟、错误率、CPU/内存占用、DAU、新增、留存与流失率',
    access: '工作区全体成员可读（观察者 / 分析师 / 管理员 / 所有者）',
  },
  {
    tier: 'analyst' as const,
    businessScope: '经营财务敏感层',
    collection: 'datasets/{source}/analyst',
    fields: '交易额 (revenue)、客单价 (avgOrderValue)、用户 ARPU (arpu)',
    access: '仅分析师、管理员、所有者可读（观察者在数据库层硬拦截）',
  },
  {
    tier: 'admin' as const,
    businessScope: '客户隐私机密层',
    collection: 'datasets/{source}/admin',
    fields: '客户标识 (customerTag)',
    access: '仅管理员与所有者可读（观察者与分析师均被数据库层硬拦截）',
  },
];

const ROLE_RANK: Record<UserRole, number> = { viewer: 0, analyst: 1, admin: 2 };

export function PermissionsView({
  workspace,
  trueRole,
  trueWorkspaceRole,
  effectiveRole,
  isSignedIn,
  isPlatformAdmin,
  serverSession,
  policies,
  onUpdatePolicy,
  members,
  platformUsers,
  onAddMember,
  onUpdateMember,
  onRemoveMember,
  onSyncTieredData,
  tierSyncing,
  previewRole,
  onChangePreviewRole,
}: PermissionsViewProps) {
  const [showAddMember, setShowAddMember] = useState(false);
  const [showTechPaths, setShowTechPaths] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [manualUid, setManualUid] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualDept, setManualDept] = useState('业务分析部');
  const [newMemberRole, setNewMemberRole] = useState<Exclude<WorkspaceRole, 'owner'>>('viewer');
  const [newMemberExport, setNewMemberExport] = useState(false);

  const isWsOwnerOrPlatformAdmin = isPlatformAdmin || trueWorkspaceRole === 'owner';
  const isWsAdmin = isWsOwnerOrPlatformAdmin || trueWorkspaceRole === 'admin';
  const canEditPolicies = !isSignedIn || isWsAdmin;
  const canSyncTiered = isSignedIn && (isWsAdmin || trueWorkspaceRole === 'analyst');

  const allowedPreviewRoles = (['admin', 'analyst', 'viewer'] as UserRole[]).filter(
    (r) => !isSignedIn || ROLE_RANK[r] <= ROLE_RANK[trueRole],
  );

  const togglePolicyBool = (
    role: 'analyst' | 'viewer',
    key: 'canExport' | 'canCreateDashboard' | 'canManageSources' | 'canManageAlerts',
  ) => {
    if (!canEditPolicies) return;
    const current = policies[role];
    onUpdatePolicy({ ...current, [key]: !current[key] });
  };

  const toggleMaskedField = (role: 'analyst' | 'viewer', fieldKey: string) => {
    if (!canEditPolicies) return;
    const current = policies[role];
    const next = current.maskedFields.includes(fieldKey)
      ? current.maskedFields.filter((f) => f !== fieldKey)
      : [...current.maskedFields, fieldKey];
    onUpdatePolicy({ ...current, maskedFields: next });
  };

  const candidateUsers = platformUsers.filter(
    (u) => !members.some((m) => m.userId === u.userId),
  );

  const handleSubmitMember = (e: React.FormEvent) => {
    e.preventDefault();
    const picked = candidateUsers.find((u) => u.userId === selectedUserId);
    if (picked) {
      onAddMember({
        userId: picked.userId,
        email: picked.email,
        displayName: picked.displayName,
        department: picked.department,
        role: newMemberRole,
        canExport: newMemberExport,
      });
    } else {
      if (!manualUid.trim() || !manualEmail.trim()) return;
      onAddMember({
        userId: manualUid.trim(),
        email: manualEmail.trim(),
        displayName: manualName.trim() || manualEmail.split('@')[0] || '成员',
        department: manualDept.trim(),
        role: newMemberRole,
        canExport: newMemberExport,
      });
    }
    setSelectedUserId('');
    setManualUid('');
    setManualEmail('');
    setManualName('');
    setNewMemberRole('viewer');
    setNewMemberExport(false);
    setShowAddMember(false);
  };

  return (
    <div className="space-y-6">
      {/* Real identity & preview boundary banner */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 dark:bg-slate-900 dark:border-slate-800">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-blue-600 shrink-0 mt-0.5 dark:text-blue-400" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              当前工作区：{workspace?.name || '默认工作区'} · 真实角色：
              {isSignedIn ? WORKSPACE_ROLE_LABELS[trueWorkspaceRole] : ROLE_LABELS[trueRole]}
            </h2>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed dark:text-slate-400">
              {isSignedIn
                ? serverSession?.claimsVerified
                  ? `已通过服务端 ID Token 校验${serverSession.isEnvWhitelistedAdmin ? '（命中环境变量管理员白名单）' : ''}。`
                  : '已连接云端 Firestore 安全规则校验。'
                : '当前为本地演示模式，登录后启用多工作区成员门禁与服务端令牌校验。'}
              {isSignedIn && effectiveRole !== trueRole
                ? ` 当前正在以「${ROLE_LABELS[effectiveRole]}」视角预览界面，不改变真实身份权限。`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="text-xs text-slate-500 whitespace-nowrap dark:text-slate-400">视角预览（仅限降级）:</span>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg dark:bg-slate-800">
            {allowedPreviewRoles.map((role) => (
              <button
                key={role}
                type="button"
                onClick={() => onChangePreviewRole(role)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  previewRole === role
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
                }`}
              >
                {ROLE_LABELS[role]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Physical 3-tier Firestore data isolation matrix */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 dark:border-slate-800">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2 dark:text-slate-100">
              <Lock className="w-4 h-4 text-slate-700 dark:text-slate-200" />
              敏感数据分级权限管控（数据库层硬拦截）
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
              业务指标按密级拆分为三层独立存储，越权请求由云端安全规则直接拒绝，杜绝仅依赖前端隐藏的数据泄漏风险。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowTechPaths((prev) => !prev)}
              aria-expanded={showTechPaths}
              className="inline-flex items-center gap-1 h-9 px-3 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer whitespace-nowrap dark:text-slate-200 dark:bg-slate-800/60 dark:border-slate-800 dark:hover:bg-slate-800"
            >
              <span>{showTechPaths ? '隐藏底层隔离路径' : '查看底层隔离路径'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-500 transition-transform duration-200  dark:text-slate-400${
                  showTechPaths ? 'rotate-180' : ''
                }`}
              />
            </button>
            {canSyncTiered && (
              <button
                type="button"
                disabled={tierSyncing}
                onClick={onSyncTieredData}
                className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0 dark:bg-blue-600 dark:hover:bg-blue-500"
              >
                <Database className="w-3.5 h-3.5" />
                {tierSyncing ? '正在分级同步...' : '同步最新样本至分级集合'}
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                <th className="py-3 px-5 whitespace-nowrap">数据密级</th>
                <th className="py-3 px-4 whitespace-nowrap">业务适用范围</th>
                <th className="py-3 px-4">覆盖指标字段</th>
                <th className="py-3 px-5">访问控制策略</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs dark:divide-slate-800/80">
              {TIER_SPEC.map((row) => (
                <tr key={row.tier} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/70">
                  <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">
                    {DATA_TIER_LABELS[row.tier]}
                  </td>
                  <td className="py-3 px-4 text-slate-800 font-medium whitespace-nowrap dark:text-slate-200">
                    <div>{row.businessScope}</div>
                    {showTechPaths && (
                      <div className="mt-1 font-mono text-[11px] font-normal text-slate-500 dark:text-slate-400">
                        {row.collection}
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-slate-700 leading-relaxed dark:text-slate-200">{row.fields}</td>
                  <td className="py-3 px-5 text-slate-600 dark:text-slate-300">{row.access}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Workspace Member Directory & Independent Isolation */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 dark:border-slate-800">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">工作区成员与授权</h3>
            <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
              {isSignedIn && isWsAdmin
                ? '成员记录作为该工作区唯一门禁，移除或降级后即时丧失所有子资源访问权。'
                : '登录工作区管理员或所有者账户后可增删成员及分配角色。'}
            </p>
          </div>
          {isSignedIn && isWsAdmin && (
            <button
              type="button"
              onClick={() => setShowAddMember((prev) => !prev)}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0 dark:text-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:hover:bg-slate-800/70"
            >
              <UserPlus className="w-3.5 h-3.5" />
              添加成员
            </button>
          )}
        </div>

        {showAddMember && (
          <form
            onSubmit={handleSubmitMember}
            className="px-5 py-4 bg-slate-50 border-b border-slate-200 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 items-end dark:bg-slate-800/60 dark:border-slate-800"
          >
            {candidateUsers.length > 0 && (
              <div className="lg:col-span-2">
                <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">从已注册账户选择</label>
                <select
                  value={selectedUserId}
                  onChange={(e) => setSelectedUserId(e.target.value)}
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                >
                  <option value="">手动输入成员 UID 与邮箱</option>
                  {candidateUsers.map((u) => (
                    <option key={u.userId} value={u.userId}>
                      {u.displayName}（{u.email}）
                    </option>
                  ))}
                </select>
              </div>
            )}

            {!selectedUserId && (
              <>
                <div>
                  <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">成员 UID</label>
                  <input
                    type="text"
                    required
                    value={manualUid}
                    onChange={(e) => setManualUid(e.target.value)}
                    placeholder="Firebase Auth UID"
                    className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg font-mono dark:bg-slate-900 dark:border-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">邮箱</label>
                  <input
                    type="email"
                    required
                    value={manualEmail}
                    onChange={(e) => setManualEmail(e.target.value)}
                    placeholder="member@company.com"
                    className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">显示名</label>
                  <input
                    type="text"
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="成员姓名"
                    className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">部门</label>
                  <input
                    type="text"
                    value={manualDept}
                    onChange={(e) => setManualDept(e.target.value)}
                    className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs text-slate-600 mb-1 dark:text-slate-300">工作区角色</label>
              <select
                value={newMemberRole}
                onChange={(e) => setNewMemberRole(e.target.value as Exclude<WorkspaceRole, 'owner'>)}
                className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg dark:bg-slate-900 dark:border-slate-800"
              >
                {isWsOwnerOrPlatformAdmin && <option value="admin">管理员</option>}
                <option value="analyst">分析师</option>
                <option value="viewer">观察者</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-2 h-9">
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={newMemberExport}
                  onChange={(e) => setNewMemberExport(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 dark:border-slate-700 dark:text-blue-400"
                />
                独立导出授权
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="submit"
                  className="h-9 px-3 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer dark:bg-blue-600 dark:hover:bg-blue-500"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddMember(false)}
                  className="h-9 px-2 text-xs text-slate-600 hover:text-slate-900 cursor-pointer dark:text-slate-300 dark:hover:text-slate-100"
                >
                  取消
                </button>
              </div>
            </div>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                <th className="py-3 px-5">成员</th>
                <th className="py-3 px-4">部门</th>
                <th className="py-3 px-4">工作区角色</th>
                <th className="py-3 px-4 text-center">独立导出授权</th>
                <th className="py-3 px-5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm dark:divide-slate-800/80">
              {members.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    <p className="font-medium text-slate-700 dark:text-slate-200">
                      {isSignedIn
                        ? '当前工作区暂无其他成员记录（或仅管理员可查看完整列表）'
                        : '当前处于本地演示模式，暂未接入云端团队成员目录'}
                    </p>
                    <p className="mt-1">
                      {isSignedIn
                        ? '工作区管理员可点击右上角「添加成员」邀请团队成员并分配角色与导出权限。'
                        : '使用右上角或左侧栏账号登录后，即可启用多工作区成员门禁、独立导出授权与角色降级预览校验；当前仍可通过上方「视角预览」体验各角色脱敏效果。'}
                    </p>
                  </td>
                </tr>
              ) : (
                members.map((member) => {
                  const isOwnerRow = member.role === 'owner';
                  const canEditRow =
                    isSignedIn &&
                    !isOwnerRow &&
                    (isWsOwnerOrPlatformAdmin ||
                      (isWsAdmin && (member.role === 'analyst' || member.role === 'viewer')));

                  return (
                    <tr key={member.userId} className="h-12 hover:bg-slate-50/70 dark:hover:bg-slate-800/70">
                      <td className="px-5">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{member.displayName}</div>
                        <div className="text-xs text-slate-500 font-mono dark:text-slate-400">{member.email}</div>
                      </td>
                      <td className="px-4 text-xs text-slate-600 dark:text-slate-300">{member.department}</td>
                      <td className="px-4">
                        {canEditRow ? (
                          <select
                            aria-label={`角色-${member.displayName}`}
                            value={member.role}
                            onChange={(e) =>
                              onUpdateMember(
                                member.userId,
                                e.target.value as Exclude<WorkspaceRole, 'owner'>,
                                member.canExport,
                                member.department,
                                member.displayName,
                              )
                            }
                            className="h-8 px-2 text-xs bg-white border border-slate-200 rounded-md dark:bg-slate-900 dark:border-slate-800"
                          >
                            {isWsOwnerOrPlatformAdmin && <option value="admin">管理员</option>}
                            <option value="analyst">分析师</option>
                            <option value="viewer">观察者</option>
                          </select>
                        ) : (
                          <span className="text-xs text-slate-700 dark:text-slate-200">
                            {WORKSPACE_ROLE_LABELS[member.role]}
                          </span>
                        )}
                      </td>
                      <td className="px-4 text-center">
                        <input
                          type="checkbox"
                          aria-label={`导出授权-${member.displayName}`}
                          checked={isOwnerRow || member.role === 'admin' || member.canExport}
                          disabled={!canEditRow || member.role === 'admin'}
                          onChange={() =>
                            onUpdateMember(
                              member.userId,
                              member.role as Exclude<WorkspaceRole, 'owner'>,
                              !member.canExport,
                              member.department,
                              member.displayName,
                            )
                          }
                          className="rounded border-slate-300 text-blue-600 disabled:opacity-50 cursor-pointer dark:border-slate-700 dark:text-blue-400"
                        />
                      </td>
                      <td className="px-5 text-right">
                        {canEditRow ? (
                          <button
                            type="button"
                            onClick={() => onRemoveMember(member.userId, member.displayName)}
                            title="移除成员"
                            aria-label={`移除-${member.displayName}`}
                            className="p-1.5 text-red-600 hover:bg-red-50 rounded-md cursor-pointer dark:text-red-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Role capability matrix */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden dark:bg-slate-900 dark:border-slate-800">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">工作区角色功能权限矩阵</h3>
          <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
            {canEditPolicies
              ? '调整当前工作区内分析师与观察者的功能授权，保存后同步至该工作区策略集合。'
              : '仅工作区管理员或所有者可修改角色策略。'}
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 dark:bg-slate-800/60 dark:border-slate-800 dark:text-slate-400">
                <th className="py-3 px-5">功能权限项</th>
                <th className="py-3 px-4 text-center">管理员 / 所有者</th>
                <th className="py-3 px-4 text-center">分析师</th>
                <th className="py-3 px-4 text-center">观察者</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm dark:divide-slate-800/80">
              {([
                { key: 'canCreateDashboard', label: '自定义与编辑仪表盘布局' },
                { key: 'canExport', label: '受控数据导出（经服务端过滤）' },
                { key: 'canManageSources', label: '接入与管理外部数据源' },
                { key: 'canManageAlerts', label: '配置与维护异常预警规则' },
              ] as const).map((item) => (
                <tr key={item.key} className="h-12 hover:bg-slate-50/70 dark:hover:bg-slate-800/70">
                  <td className="px-5 text-slate-800 dark:text-slate-200">{item.label}</td>
                  <td className="px-4 text-center text-xs text-emerald-700 font-medium dark:text-emerald-400">
                    始终允许
                  </td>
                  <td className="px-4 text-center">
                    <input
                      type="checkbox"
                      aria-label={`分析师-${item.label}`}
                      checked={policies.analyst[item.key]}
                      disabled={!canEditPolicies}
                      onChange={() => togglePolicyBool('analyst', item.key)}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-600 disabled:opacity-50 cursor-pointer dark:border-slate-700 dark:text-blue-400"
                    />
                  </td>
                  <td className="px-4 text-center">
                    <input
                      type="checkbox"
                      aria-label={`观察者-${item.label}`}
                      checked={policies.viewer[item.key]}
                      disabled={!canEditPolicies}
                      onChange={() => togglePolicyBool('viewer', item.key)}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-600 disabled:opacity-50 cursor-pointer dark:border-slate-700 dark:text-blue-400"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Secondary UI field masking rules */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 dark:bg-slate-900 dark:border-slate-800">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">附加视图脱敏策略（二次防护）</h3>
          <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
            在数据库分级硬拦截之上，勾选字段可额外对界面展示及服务端导出内容进行脱敏掩码或字段剔除。
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-1">
          {(['analyst', 'viewer'] as const).map((role) => (
            <div key={role} className="space-y-2.5">
              <div className="text-xs font-semibold text-slate-700 border-b border-slate-100 pb-2 dark:text-slate-200 dark:border-slate-800/80">
                {ROLE_LABELS[role]}脱敏字段
              </div>
              <div className="space-y-2">
                {SENSITIVE_FIELDS.map((field) => (
                  <label
                    key={`${role}-${field.key}`}
                    className="flex items-center justify-between text-sm text-slate-700 cursor-pointer py-1 dark:text-slate-200"
                  >
                    <span>{field.label}</span>
                    <input
                      type="checkbox"
                      checked={policies[role].maskedFields.includes(field.key)}
                      disabled={!canEditPolicies}
                      onChange={() => toggleMaskedField(role, field.key)}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-600 disabled:opacity-50 dark:border-slate-700 dark:text-blue-400"
                    />
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
