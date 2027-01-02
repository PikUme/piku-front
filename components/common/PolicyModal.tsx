'use client';

import React, { useId, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';

interface PolicyModalProps {
  title: string;
  content: string;
  onClose: () => void;
  onAgree?: () => void;
}

const PolicyModal = ({ title, content, onClose, onAgree }: PolicyModalProps) => {
  useBodyScrollLock(true);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    contentRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const getFocusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [tabindex="0"]',
    ));
    const handleFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.contains(event.target)) {
        contentRef.current?.focus({ preventScroll: true });
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = getFocusable();
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 bg-black/50 flex justify-center items-center z-50">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="bg-white dark:bg-black rounded-lg shadow-2xl w-11/12 md:w-2/3 max-w-2xl max-h-[80vh] flex flex-col">
        <div className="flex justify-between items-center p-4 border-b dark:border-gray-700">
          <h2 id={titleId} className="text-lg font-semibold dark:text-white">{title}</h2>
          <button type="button" aria-label="약관 창 닫기" onClick={onClose} className="text-gray-500 hover:text-gray-800 dark:hover:text-white">
            <X size={24} />
          </button>
        </div>
        <div ref={contentRef} tabIndex={0} role="region" aria-labelledby={titleId} className="p-6 overflow-y-auto min-h-0">
          <pre className="whitespace-pre-wrap text-sm text-gray-700 dark:text-gray-300 font-sans">{content}</pre>
        </div>
        <div className="p-4 border-t dark:border-gray-700 flex justify-end space-x-2">
          <button
            type="button"
            onClick={onClose}
            className="bg-gray-200 dark:bg-gray-700 text-black dark:text-white px-4 py-2 rounded-md cursor-pointer hover:bg-black hover:text-white dark:hover:bg-gray-600"
          >
            닫기
          </button>
          {onAgree && (
            <button
              type="button"
              onClick={onAgree}
              className="bg-blue-500 text-white px-4 py-2 rounded-md cursor-pointer hover:bg-blue-600"
            >
              동의
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default PolicyModal;
