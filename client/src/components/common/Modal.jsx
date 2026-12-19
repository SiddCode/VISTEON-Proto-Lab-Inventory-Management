import React, { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

// Global ordered stack of open modal IDs so nested modals (e.g. Print Label opened inside View Content)
// always render strictly above underlying modals and handle Escape / body scroll lock independently.
let openModalStack = [];
const stackListeners = new Set();

const notifyStackChange = () => {
  stackListeners.forEach((cb) => cb([...openModalStack]));
};

const pushModalToStack = (id) => {
  if (!openModalStack.includes(id)) {
    openModalStack = [...openModalStack, id];
    document.body.style.overflow = 'hidden';
    notifyStackChange();
  }
};

const removeModalFromStack = (id) => {
  if (openModalStack.includes(id)) {
    openModalStack = openModalStack.filter((item) => item !== id);
    if (openModalStack.length === 0) {
      document.body.style.overflow = '';
    }
    notifyStackChange();
  }
};

export default function Modal({ isOpen, onClose, title, children, maxWidth = 'max-w-2xl' }) {
  const modalId = useId();
  const [stackOrder, setStackOrder] = useState([]);

  useEffect(() => {
    const listener = (nextStack) => setStackOrder(nextStack);
    stackListeners.add(listener);
    return () => {
      stackListeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (isOpen) {
      pushModalToStack(modalId);
    } else {
      removeModalFromStack(modalId);
    }
    return () => {
      removeModalFromStack(modalId);
    };
  }, [isOpen, modalId]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        const topModalId = openModalStack[openModalStack.length - 1];
        if (topModalId === modalId) {
          e.stopPropagation();
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose, modalId]);

  if (!isOpen) return null;

  const idx = stackOrder.indexOf(modalId);
  const stackLevel = idx >= 0 ? idx : openModalStack.length;
  const zIndex = 50 + stackLevel * 10;

  return createPortal(
    <div
      className="fixed inset-0 overflow-y-auto"
      style={{ zIndex }}
      role="dialog"
      aria-modal="true"
      aria-label={typeof title === 'string' ? title : 'Dialog'}
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />

      {/* Modal Dialog */}
      <div
        className="relative flex min-h-full items-center justify-center p-4 text-center sm:p-0"
        onClick={onClose}
      >
        <div
          className={`relative transform overflow-hidden rounded-xl bg-white text-left shadow-2xl transition-all sm:my-8 w-full ${maxWidth} border border-gray-100`}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-gray-100 px-6 py-4 bg-gray-50/50">
            <h3 className="text-lg font-bold text-[#20252B]">{title}</h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Body */}
          <div className="px-6 py-5 max-h-[calc(85vh-120px)] overflow-y-auto">{children}</div>
        </div>
      </div>
    </div>,
    document.body
  );
}
