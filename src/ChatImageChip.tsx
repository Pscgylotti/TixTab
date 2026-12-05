import { X } from 'lucide-react';
import type { ChatImageAttachment } from './chatAttachments';
import { t } from './i18n';

export default function ChatImageChip({
  image,
  disabled,
  onRemove,
}: {
  image: ChatImageAttachment;
  disabled: boolean;
  onRemove: () => void;
}) {
  return (
    <div className="chat-context chat-image-attachment">
      <img src={image.image} alt={image.name} />
      <span title={image.name}>{image.name}</span>
      <button
        type="button"
        className="icon-button"
        disabled={disabled}
        aria-label={t('移除图片 {0}', image.name)}
        onClick={onRemove}
      >
        <X size={14} />
      </button>
    </div>
  );
}
