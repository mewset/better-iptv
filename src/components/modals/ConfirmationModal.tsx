import { useModalDialog } from '../../hooks/useModalDialog';
import ModalFrame from './ModalFrame';
import { dangerButton, neutralButton, primaryButton } from './dialogStyles';

interface ConfirmationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  confirmVariant?: 'danger' | 'primary';
}

export default function ConfirmationModal({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  confirmVariant = 'primary',
}: ConfirmationModalProps) {
  const dialog = useModalDialog({ isOpen, onCancel: onClose });
  if (!isOpen) return null;

  const handleConfirm = () => {
    onConfirm();
    onClose();
  };

  return (
    <ModalFrame dialog={dialog} title={title} onClose={onClose}>
      <p className="mt-2 break-words text-sm leading-relaxed text-text-muted">{message}</p>
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" onClick={onClose} className={neutralButton}>
          {cancelText}
        </button>
        <button
          type="button"
          onClick={handleConfirm}
          className={confirmVariant === 'danger' ? dangerButton : primaryButton}
        >
          {confirmText}
        </button>
      </div>
    </ModalFrame>
  );
}
