import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PolicyModal from '../PolicyModal';

describe('PolicyModal', () => {
  it('본문에 초점을 두고 Tab을 양방향으로 순환한다', () => {
    render(<PolicyModal title="이용약관" content="약관 본문" onClose={vi.fn()} onAgree={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: '이용약관' });
    const content = screen.getByRole('region', { name: '이용약관' });
    const first = screen.getByRole('button', { name: '약관 창 닫기' });
    const last = screen.getByRole('button', { name: '동의' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(content).toHaveFocus();
    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
  });

  it('창 밖 초점과 body의 Tab을 처리하고 해제 후 외부 초점을 허용한다', () => {
    const { unmount } = render(<><button>배경</button><PolicyModal title="이용약관" content="본문" onClose={vi.fn()} onAgree={vi.fn()} /></>);
    const background = screen.getByRole('button', { name: '배경' });
    const content = screen.getByRole('region', { name: '이용약관' });
    background.focus();
    expect(content).toHaveFocus();
    content.blur();
    expect(document.body).toHaveFocus();
    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('button', { name: '동의' })).toHaveFocus();
    unmount();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    expect(outside).toHaveFocus();
    outside.remove();
  });

  it('Escape로 닫기를 요청한다', () => {
    const close = vi.fn();
    render(<PolicyModal title="개인정보 처리방침" content="본문" onClose={close} />);
    fireEvent.keyDown(screen.getByRole('region', { name: '개인정보 처리방침' }), { key: 'Escape' });
    expect(close).toHaveBeenCalledOnce();
  });
});
