/**
 * 登出页（阶段 0 · 独立登出确认页）。
 *
 * 修正：此前顶栏登出按钮直接 `navigate('/')`，等于退回官网首页，没有登出页。
 * 现改为跳到 `/logout`：本页在挂载时执行 `signOut()`（清除本地 mock 登录标记），
 * 随后展示「已安全退出」确认卡片，提供「重新登录」与「返回官网」两个出口。
 *
 * 样式：浅色商务风（DESIGN.md）——与 LoginPage 同构的居中卡片。
 */
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, LogIn } from 'lucide-react';
import { signOut } from '@/lib/auth';
import { useLang } from '@/i18n/lang';

export function LogoutPage() {
  const { t } = useLang();
  // 挂载即清除登录态（幂等：未登录时 removeItem 无副作用）。
  useEffect(() => {
    signOut();
  }, []);

  return (
    <div className="min-h-dvh bg-bg-base flex items-center justify-center p-6">
      <div className="bg-white rounded-lg border border-border shadow-default p-8 w-full max-w-sm text-center">
        {/* 成功图标（绿） */}
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-success/10 text-success-hover mb-4">
          <CheckCircle2 className="h-6 w-6" />
        </div>

        <h1 className="text-lg font-semibold text-text-primary tracking-tight">{t('你已安全退出', 'You Have Signed Out', '你已安全登出')}</h1>
        <p className="text-xs text-text-tertiary mt-1.5 mb-6">
          {t(
            '登录会话已结束。感谢使用 Acme Auth Demo。',
            'Your session has ended. Thank you for using Acme Auth Demo.',
            '登入工作階段已結束。感謝使用 Acme Auth Demo。',
          )}
        </p>

        <div className="flex flex-col gap-2">
          <Link
            to="/login"
            className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover flex items-center justify-center gap-1.5"
          >
            <LogIn className="h-4 w-4" /> {t('重新登录', 'Sign In Again', '重新登入')}
          </Link>
          <Link
            to="/"
            className="w-full rounded-lg border border-border px-4 py-2.5 text-sm font-medium text-text-secondary transition-colors hover:bg-bg-base flex items-center justify-center gap-1.5"
          >
            <ArrowLeft className="h-4 w-4" /> {t('返回官网', 'Back to Home', '返回官網')}
          </Link>
        </div>
      </div>
    </div>
  );
}
