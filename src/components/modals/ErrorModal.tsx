import { AlertCircle } from 'lucide-react';
import { useModalDialog } from '../../hooks/useModalDialog';
import ModalFrame from './ModalFrame';
import { neutralButton } from './dialogStyles';

interface ErrorModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  message: string;
  buttonText?: string;
}

export default function ErrorModal({
  isOpen,
  onClose,
  title,
  message,
  buttonText = 'OK',
}: ErrorModalProps) {
  const dialog = useModalDialog({ isOpen, onCancel: onClose });
  if (!isOpen) return null;

  return (
    <ModalFrame
      dialog={dialog}
      title={title}
      icon={<AlertCircle className="mt-1 h-5 w-5 shrink-0 text-danger" aria-hidden="true" />}
      onClose={onClose}
    >
      <p className="mt-2 break-words text-sm leading-relaxed text-text-muted">{message}</p>
      <div className="mt-6 flex justify-end">
        <button type="button" onClick={onClose} className={neutralButton}>
          {buttonText}
        </button>
      </div>
    </ModalFrame>
  );
}
