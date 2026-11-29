import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { useLang } from '@/i18n/lang';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  /** 宽度 class，默认 max-w-2xl。 */
  widthClass?: string;
}

/** 原型 openModal/closeModal：基于 Radix Dialog，样式沿用原型 modal-box。 */
export function Modal({
  open,
  onClose,
  title,
  children,
  widthClass = 'max-w-2xl',
}: ModalProps) {
  const { t } = useLang();
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-bg" />
        <Dialog.Content
          className={`modal-box ${widthClass}`}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <div className="px-6 py-4 border-b border-border flex items-center justify-between">
            <Dialog.Title className="font-semibold text-lg text-text-primary tracking-tight" style={{ letterSpacing: '-0.01em' }}>
              {title}
            </Dialog.Title>
            <button
              onClick={onClose}
              className="w-8 h-8 rounded hover:bg-bg-base flex items-center justify-center cursor-pointer"
              aria-label={t('关闭', 'Close', '關閉')}
            >
              <X className="text-text-tertiary w-4 h-4" />
            </button>
          </div>
          <div className="p-6">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
